import { DI, IContainer } from "aurelia";
import { InterfaceSymbol } from "@aurelia/kernel";
import {SocketioOptions, Transport, TransportConfig, TransportEntry, TransportWithConfig} from './enums/api';
import {CodecEntry, CodecWithConfig, ICodec, IPaginationParams, ITransport} from './interfaces/api';
import {PaginationParam} from './enums/pagination';

export interface CsrfConfig {
    enabled: boolean;
    metaName: string;
    headerName: string;
}

export interface AuthConfig {
    /** Where the access token is refreshed — `refreshToken()` posts there (HTTP transport, the refresh cookie). */
    refreshUrl: string;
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
    /**
     * Codecs applied to every request and response, as registerGlobalCodec(): a codec as it is, or a codec built by
     * the container with its configuration (CodecWithConfig), once, at the first request
     */
    codecs?: CodecEntry[];
    /**
     * The names of the query parameters of the page asked (withPagination); default: page and per-page
     */
    pagination?: IPaginationParams;
    /**
     * Auth: where the access token is refreshed (`refreshToken()`, `AuthReconnectCodec`); none by default.
     */
    auth?: AuthConfig;
}

/** Delay (ms) a request waits for the socket answer when the configuration gives none. */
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
    /** The codecs of the configuration once built (null until the first request) */
    private _configCodecs: ICodec[] | null = null;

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
     * The codecs of the configuration (codecs, built by the container the first time), then the registered ones
     */
    getGlobalCodecs(): ICodec[] {
        if (this._configCodecs === null) {
            this._configCodecs = (this._config.codecs ?? []).map((entry) => {
                return this.buildCodec(entry);
            });
        }
        return [
            ...this._configCodecs,
            ...this._globalCodecs,
        ];
    }

    /**
     * Delay (ms) before the fallback to the next transport, null when there is no fallback (default)
     */
    getFallback(): number | null {
        return this._config.fallback ?? null;
    }

    /**
     * Where the access token is refreshed (`auth.refreshUrl`), null when the application configured none.
     */
    getRefreshUrl(): string | null {
        return this._config.auth?.refreshUrl ?? null;
    }

    /**
     * The names of the query parameters of the page asked, those of the configuration else the defaults
     */
    getPaginationParams(): Required<IPaginationParams> {
        return {
            currentPageParam: this._config.pagination?.currentPageParam ?? PaginationParam.CurrentPage,
            limitParam: this._config.pagination?.limitParam ?? PaginationParam.Limit,
        };
    }

    getCsrfConfig(): CsrfConfig {
        return this._config.csrf ?? { enabled: true, metaName: 'csrf', headerName: 'X-CSRF-Token' };
    }

    getConfig(): ConfigInterface {
        return this._config;
    }

    get<K extends keyof ConfigInterface>(key: K): ConfigInterface[K] {
        return this._config[key];
    }

    set<K extends keyof ConfigInterface>(key: K, val: ConfigInterface[K]): ConfigInterface[K] {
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
     * How long (ms) a request waits for the ack of this transport — the socket — before it is rejected: the
     * requestTimeout of the transport entry, else the default.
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
    getSocketOptions(transport: Transport): SocketioOptions {
        const entry = this.getTransportEntry(transport);
        let options: SocketioOptions = {};
        if (entry && this.isTransportWithConfig(entry) && entry.socketOptions !== undefined) {
            options = entry.socketOptions;
        }
        return options;
    }

    /**
     * The configuration entry of a transport, bare (`Transport.Http`) or with its settings; undefined when the
     * transport is not configured.
     */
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
     * A codec as it is, or built by the container with its configuration as first argument: the container is active
     * while it builds, so the constructor of the codec resolves its services by resolve()
     */
    private buildCodec(entry: CodecEntry): ICodec {
        let codec: ICodec;
        if (this.isCodecWithConfig(entry)) {
            if (this._container === null) {
                throw new Error('No container to build the codec');
            }
            codec = this._container.invoke(entry.type, [entry.config]);
        } else {
            codec = entry;
        }
        return codec;
    }

    private isCodecWithConfig(entry: CodecEntry): entry is CodecWithConfig {
        return 'type' in entry;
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