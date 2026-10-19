import { DI, IContainer } from "aurelia";
import { InterfaceSymbol } from "@aurelia/kernel";
import {Transport, TransportConfig, TransportEntry, TransportWithConfig} from './enums/api';
import {ITransport} from './interfaces/api';

export interface CsrfConfig {
    enabled: boolean;
    metaName: string;
    headerName: string;
}

export interface ConfigInterface {
    transports?: TransportConfig;
    baseUrl?: string;
    csrf?: CsrfConfig;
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

    setContainer(container: IContainer): void {
        this._container = container;
    }

    getContainer(): IContainer | null {
        return this._container;
    }

    registerTransportInterface(type: Transport, iface: InterfaceSymbol<ITransport>): void {
        this._transportInterfaces.set(type, iface);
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

    getTransport(type: Transport): ITransport | null {
        if (!this._container) {
            return null;
        }

        const iface = this._transportInterfaces.get(type);
        if (iface) {
            return this._container.get(iface);
        }

        if (type === Transport.Socketio) {
            try {
                const { ISocketioService } = require('./services/socketio-service');
                this._transportInterfaces.set(type, ISocketioService);
                return this._container.get(ISocketioService);
            } catch (e) {
                throw new Error(
                    'Socketio transport configured but socket.io-client is not installed. ' +
                    'Install it with: npm install socket.io-client'
                );
            }
        }

        return null;
    }

    getAvailableTransports(): ITransport[] {
        return this.getTransports()
            .map(t => this.getTransport(t))
            .filter((t): t is ITransport => t !== null);
    }
}