import {DI, ILogger, IPlatform, resolve} from 'aurelia';
import {io, type Socket} from 'socket.io-client';
import {IBleetConfiguration} from '../configure';
import {SocketioOptions, Transport} from '../enums/api';

interface IListener {
    event: string;
    callback: (...args: unknown[]) => void;
}

export interface ISocketioManagerService extends SocketioManagerService {}
export const ISocketioManagerService = DI.createInterface<ISocketioManagerService>(
    'ISocketioManagerService',
    (x) => x.singleton(SocketioManagerService)
);

/**
 * Live (push) layer: one socket per namespace, the reconnection (exponential backoff WITHOUT giving up: a wanted
 * namespace reconnects until disconnect() — logout — is asked; immediate retry when the tab or the network wakes up),
 * and the REGISTRY of the push subscriptions (attached again on every new socket: a reconnection creates a new socket,
 * the server pushes its snapshot again and the state resynchronises by itself). Socket only: no HTTP fallback for live.
 *
 * The token is not the business of the manager: the socket.io options given to connect() are kept per namespace and
 * replayed at each reconnection. The application puts `auth` there as a FUNCTION — the socket.io-client contract,
 * `auth: (cb) => cb({ token })` — called at each handshake: the token is fresh without the manager knowing the session.
 */
export class SocketioManagerService {
    private readonly sockets = new Map<string, Socket>();
    /** socket.io options per namespace, replayed at each reconnection */
    private readonly options = new Map<string, SocketioOptions>();
    /** namespaces kept connected (removed by disconnect / logout) */
    private readonly wanted = new Set<string>();
    /** push subscriptions per namespace (source of truth, attached again on every new socket) */
    private readonly listeners = new Map<string, IListener[]>();
    private readonly reconnectAttempts = new Map<string, number>();
    private readonly reconnectTimers = new Map<string, number>();
    private readonly connectionPromises = new Map<string, Promise<boolean>>();
    private readonly reconnectDelay = 1000;
    private readonly reconnectDelayMax = 30000;

    /**
     * Wake-up: a tab visible again or the network back reconnects the wanted namespaces AT ONCE (the backoff timers
     * may have been frozen or lost while the tab was in the background).
     */
    public constructor(
        private readonly logger: ILogger = resolve(ILogger).scopeTo('SocketioManagerService'),
        private readonly config: IBleetConfiguration = resolve(IBleetConfiguration),
        private readonly p: IPlatform = resolve(IPlatform),
    ) {
        this.logger.trace('constructor');
        this.p.document.addEventListener('visibilitychange', () => {
            if (this.p.document.visibilityState === 'visible') {
                this.wakeUp();
            }
        });
        this.p.window.addEventListener('online', () => this.wakeUp());
    }

    /**
     * Opens the socket of the namespace with the options given here, else the ones given before, else the
     * socketOptions of the Socketio transport entry. The push subscriptions are attached BEFORE the `connect` event
     * (the server pushes its snapshot on connection): this is what makes a reconnection transparent for the pages.
     * socket.io shares the connection by URL: a namespace already open elsewhere gives an ALREADY connected socket,
     * whose `connect` event does not fire again — the promise resolves at once then.
     */
    public connect(namespace = '/', options?: SocketioOptions): Promise<boolean> {
        if (options !== undefined) {
            this.options.set(namespace, options);
        }
        if (this.connectionPromises.has(namespace)) {
            return this.connectionPromises.get(namespace) as Promise<boolean>;
        }
        if (this.sockets.get(namespace)?.connected === true) {
            return Promise.resolve(true);
        }
        this.clearReconnectTimer(namespace);
        this.wanted.add(namespace);
        if (this.sockets.has(namespace)) {
            this.cleanupSocket(namespace);
        }

        const promise = new Promise<boolean>((resolve) => {
            const url = this.config.getBaseUrl(Transport.Socketio) + namespace;
            this.logger.trace('connect', url);
            const socket = io(url, {
                transports: ['websocket'],
                timeout: 20000,
                ...(this.options.get(namespace) ?? this.config.getSocketOptions(Transport.Socketio)),
                reconnection: false,
            });
            this.setupSocketListeners(socket, namespace);
            for (const sub of this.listeners.get(namespace) ?? []) {
                socket.on(sub.event, sub.callback);
            }
            this.sockets.set(namespace, socket);
            socket.on('connect', () => resolve(true));
            socket.on('connect_error', (error) => {
                this.logger.warn('connect_error', namespace, error.message);
                resolve(false);
            });
            if (socket.connected === true) {
                resolve(true);
            }
        }).finally(() => this.connectionPromises.delete(namespace));

        this.connectionPromises.set(namespace, promise);
        return promise;
    }

    public disconnect(namespace: string | null = null): void {
        if (namespace === null) {
            this.wanted.clear();
            this.sockets.forEach((_, ns) => this.cleanupSocket(ns));
            this.sockets.clear();
            this.reconnectTimers.forEach((timer) => this.p.window.clearTimeout(timer));
            this.reconnectTimers.clear();
            this.reconnectAttempts.clear();
            this.connectionPromises.clear();
            return;
        }
        this.wanted.delete(namespace);
        this.cleanupSocket(namespace);
        this.sockets.delete(namespace);
        this.reconnectAttempts.delete(namespace);
        this.connectionPromises.delete(namespace);
        this.clearReconnectTimer(namespace);
    }

    public isConnected(namespace: string): boolean {
        return this.sockets.get(namespace)?.connected === true;
    }

    /**
     * A connection is in flight (handshake running): the transport waits for it instead of going elsewhere.
     */
    public isConnecting(namespace: string): boolean {
        return this.connectionPromises.has(namespace);
    }

    /**
     * Registers the subscription first (source of truth, attached again by connect() on every new socket, a
     * reconnection included), then attaches it at once when a socket already exists (connect() only attaches on the
     * sockets it creates).
     */
    public on<T>(namespace: string, event: string, callback: (data: T) => void): Promise<boolean> {
        const cb = callback as (...args: unknown[]) => void;
        const list = this.listeners.get(namespace) ?? [];
        list.push({ event, callback: cb });
        this.listeners.set(namespace, list);
        const socket = this.sockets.get(namespace);
        const promise = this.ensureConnection(namespace);
        socket?.on(event, cb);
        return promise;
    }

    public off(namespace: string, event: string, callback: (...args: unknown[]) => void): void {
        const list = this.listeners.get(namespace) ?? [];
        this.listeners.set(
            namespace,
            list.filter((sub) => sub.event !== event || sub.callback !== callback),
        );
        this.sockets.get(namespace)?.off(event, callback);
    }

    /**
     * Fire-and-forget: connects when needed and emits without waiting for an ack (an answer, if any, comes by a push).
     */
    public emit(namespace: string, event: string, payload: unknown = {}): Promise<void> {
        return this.ensureConnection(namespace).then(() => {
            this.sockets.get(namespace)?.emit(event, payload);
        });
    }

    /**
     * Request / response through the socket.io ack: connects when needed, emits `event` and resolves with the answer
     * of the server; rejected after the requestTimeout of the Socketio transport entry (5 s by default).
     */
    public request<T>(namespace: string, event: string, payload: unknown = {}): Promise<T> {
        return this.ensureConnection(namespace).then((ok) => new Promise<T>((resolve, reject) => {
            const socket = this.sockets.get(namespace);
            if (ok === false || socket === undefined) {
                reject(new Error(`Socket unavailable (${namespace})`));
                return;
            }
            const timer = this.p.window.setTimeout(() => reject(new Error(`WS request timeout (${event})`)), this.config.getRequestTimeout(Transport.Socketio));
            socket.emit(event, payload, (response: T) => {
                this.p.window.clearTimeout(timer);
                resolve(response);
            });
        }));
    }

    private ensureConnection(namespace: string): Promise<boolean> {
        if (this.sockets.get(namespace)?.connected === true) {
            return Promise.resolve(true);
        }
        if (this.connectionPromises.has(namespace)) {
            return this.connectionPromises.get(namespace) as Promise<boolean>;
        }
        return this.connect(namespace);
    }

    /**
     * Every disconnection SUFFERED reconnects ('io client disconnect' is our own cleanup / logout).
     */
    private setupSocketListeners(socket: Socket, namespace: string): void {
        socket.on('connect', () => {
            this.logger.trace('connect:success', namespace);
            this.reconnectAttempts.set(namespace, 0);
        });
        socket.on('connect_error', () => this.scheduleReconnect(namespace));
        socket.on('disconnect', (reason: string) => {
            this.logger.warn('disconnect', namespace, reason);
            if (reason !== 'io client disconnect') {
                this.scheduleReconnect(namespace);
            }
        });
    }

    /**
     * Wake-up (tab visible, network back): immediate reconnection of the wanted namespaces, backoff reset.
     */
    private wakeUp(): void {
        for (const namespace of this.wanted) {
            if (this.sockets.get(namespace)?.connected !== true) {
                this.clearReconnectTimer(namespace);
                this.reconnectAttempts.set(namespace, 0);
                void this.connect(namespace);
            }
        }
    }

    /**
     * Disconnects a socket still CONNECTING too (otherwise it would end up as a zombie).
     */
    private cleanupSocket(namespace: string): void {
        const socket = this.sockets.get(namespace);
        if (socket !== undefined) {
            socket.removeAllListeners();
            socket.disconnect();
        }
    }

    private clearReconnectTimer(namespace: string): void {
        const timer = this.reconnectTimers.get(namespace);
        if (timer !== undefined) {
            this.p.window.clearTimeout(timer);
            this.reconnectTimers.delete(namespace);
        }
    }

    /**
     * WITHOUT giving up: a wanted namespace retries forever (growing delay, capped at 30 s) until an explicit
     * disconnect (logout). The counter only sets the delay; it is reset on connection and wake-up.
     */
    private scheduleReconnect(namespace: string): void {
        if (this.wanted.has(namespace) === false) {
            return;
        }
        this.clearReconnectTimer(namespace);
        const attempts = this.reconnectAttempts.get(namespace) ?? 0;
        const delay = Math.min(this.reconnectDelay * Math.pow(1.5, attempts), this.reconnectDelayMax);
        this.logger.trace('scheduleReconnect', namespace, `${Math.round(delay)} ms`);
        const timer = this.p.window.setTimeout(() => {
            this.reconnectAttempts.set(namespace, attempts + 1);
            if (this.connectionPromises.has(namespace) === false) {
                void this.connect(namespace).then((ok) => {
                    if (ok === false) {
                        this.scheduleReconnect(namespace);
                    }
                });
            }
        }, delay);
        this.reconnectTimers.set(namespace, timer);
    }
}
