import type {ManagerOptions, SocketOptions} from 'socket.io-client';

export enum Transport {
    Socketio = 'socketio',
    Http = 'http',
}

/**
 * The socket.io-client options of a connection
 */
export type SocketioOptions = Partial<ManagerOptions & SocketOptions>;

export interface TransportWithConfig {
    type: Transport;
    baseUrl?: string;
    /**
     * Socketio only: how long (ms) a request waits for the server ack before it is rejected. Default:
     * `DEFAULT_SOCKETIO_REQUEST_TIMEOUT` (5 000 ms). The replay on the next transport depends on `fallback` only.
     */
    requestTimeout?: number;
    /**
     * Socketio only: socket.io-client options of a connection opened without options of its own (by a request,
     * `on()` or `emit()`), e.g. `auth: (cb) => cb({ token })`, called at each handshake so the token is fresh.
     */
    socketOptions?: SocketioOptions;
}

export type TransportEntry = Transport | TransportWithConfig;
export type TransportConfig = TransportEntry | TransportEntry[];
