import { DI, IContainer } from "aurelia";
import { InterfaceSymbol } from "@aurelia/kernel";
import {Transport, TransportConfig, TransportEntry, TransportWithConfig} from './enums/api';
import {ICodec, ITransport} from './interfaces/api';

export interface CsrfConfig {
    enabled: boolean;
    metaName: string;
    headerName: string;
}

export interface ConfigInterface {
    transports?: TransportConfig;
    baseUrl?: string;
    csrf?: CsrfConfig;
    /**
     * Delay (ms) given to a transport before the request is replayed on the next one; null (default): no fallback,
     * the first available transport answers. A request can override it with withFallback().
     */
    fallback?: number | null;
    /** Codecs applied to every request and response, as registerGlobalCodec() */
    codecs?: ICodec[];
}

/** Le délai d'attente d'une réponse sur le socket, en ms, quand la configuration n'en donne pas. */
export const DEFAULT_SOCKETIO_REQUEST_TIMEOUT = 5000;

export interface IBleetConfiguration extends Configure {}
export const IBleetConfiguration = DI.createInterface<IBleetConfiguration>(
    'IBleetConfiguration',
    x => x.singleton(Configure)
);

export class Configure {
    protected _config: ConfigInterface = {
        transports: Transport.Http,
        csrf: {
            enabled: true,
            metaName: 'csrf',
            headerName: 'X-CSRF-Token',
        }
    };

    private _container: IContainer | null = null;
    private _transportInterfaces = new Map<Transport, InterfaceSymbol<ITransport>>();
    private _globalCodecs: ICodec[] = [];

    setContainer(container: IContainer): void {
        this._container = container;
    }

    getContainer(): IContainer | null {
        return this._container;
    }

    registerTransportInterface(type: Transport, iface: InterfaceSymbol<ITransport>): void {
        this._transportInterfaces.set(type, iface);
    }

    /**
     * Codec applied to every request, after the CSRF codec and before the codecs of the request (encode), and to every
     * response before the codecs of the request (decode): an Authorization header, a common decoding.
     */
    registerGlobalCodec(codec: ICodec): void {
        this._globalCodecs.push(codec);
    }

    /**
     * The codecs of the configuration (codecs), then the registered ones
     */
    getGlobalCodecs(): ICodec[] {
        return [
            ...(this._config.codecs ?? []),
            ...this._globalCodecs,
        ];
    }

    /**
     * Delay (ms) before the fallback to the next transport, null when there is no fallback (default)
     */
    getFallback(): number | null {
        return this._config.fallback ?? null;
    }

    getCsrfConfig(): CsrfConfig {
        return this._config.csrf ?? { enabled: true, metaName: 'csrf', headerName: 'X-CSRF-Token' };
    }

    getConfig(): ConfigInterface {
        return this._config;
    }

    get<T = unknown>(key: string): T {
        return this._config[key] as T;
    }

    set<T>(key: string, val: T): T {
        this._config[key] = val;
        return val;
    }

    getTransports(): Transport[] {
        const cfg = this._config.transports ?? Transport.Http;
        const entries: TransportEntry[] = Array.isArray(cfg) ? cfg : [cfg];
        return entries.map(entry => this.isTransportWithConfig(entry) ? entry.type : entry);
    }

    getBaseUrl(transport: Transport): string {
        const entry = this.getTransportEntry(transport);
        if (entry && this.isTransportWithConfig(entry) && entry.baseUrl !== undefined) {
            return entry.baseUrl;
        }
        return this._config.baseUrl ?? '';
    }

    /**
     * Combien de temps (ms) une requête attend l'ack de ce transport — le socket — avant d'être rejetée : celui de
     * l'entrée de transport (`requestTimeout`), sinon le défaut. Passé ce délai, l'`ApiService` rejoue la requête sur
     * le transport suivant : le régler plus haut que la plus longue requête qui passe par le socket.
     */
    getRequestTimeout(transport: Transport): number {
        const entry = this.getTransportEntry(transport);
        let timeout = DEFAULT_SOCKETIO_REQUEST_TIMEOUT;
        if (entry && this.isTransportWithConfig(entry) && entry.requestTimeout !== undefined) {
            timeout = entry.requestTimeout;
        }
        return timeout;
    }

    /**
     * socket.io-client options of a connection opened without options of its own (`socketOptions` of the transport
     * entry), none by default.
     */
    getSocketOptions(transport: Transport): Record<string, any> {
        const entry = this.getTransportEntry(transport);
        let options: Record<string, any> = {};
        if (entry && this.isTransportWithConfig(entry) && entry.socketOptions !== undefined) {
            options = entry.socketOptions;
        }
        return options;
    }

    /** L'entrée de configuration d'un transport, nue (`Transport.Http`) ou avec ses réglages ; `undefined` s'il n'est
     * pas configuré. */
    private getTransportEntry(transport: Transport): TransportEntry | undefined {
        const cfg = this._config.transports ?? Transport.Http;
        const entries: TransportEntry[] = Array.isArray(cfg) ? cfg : [cfg];
        return entries.find(e =>
            this.isTransportWithConfig(e) ? e.type === transport : e === transport
        );
    }

    private isTransportWithConfig(entry: TransportEntry): entry is TransportWithConfig {
        return typeof entry === 'object' && 'type' in entry;
    }

    /**
     * The transport registered for this type (ApiConfiguration registers Http and Socketio), null without container
     * or registration.
     */
    getTransport(type: Transport): ITransport | null {
        let transport: ITransport | null = null;
        const iface = this._transportInterfaces.get(type);
        if (this._container !== null && iface !== undefined) {
            transport = this._container.get(iface);
        }
        return transport;
    }

    getAvailableTransports(): ITransport[] {
        return this.getTransports()
            .map(t => this.getTransport(t))
            .filter((t): t is ITransport => t !== null);
    }
}