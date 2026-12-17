import {DI, ILogger, resolve} from 'aurelia';
import {IHttpRequest, IHttpResponse, ITransport} from '../interfaces/api';
import {SocketioOptions, Transport} from '../enums/api';
import {ISocketioManagerService} from './socketio-manager-service';
import {formFields} from '../helpers/form';

export interface ISocketioService extends SocketioService {}
export const ISocketioService = DI.createInterface<ISocketioService>(
    'ISocketioService',
    (x) => x.singleton(SocketioService)
);

/**
 * Socket transport of the ApiService (request / response through the ack of `method:url`). It opens NO socket of its
 * own: it DELEGATES to the SocketioManagerService — one socket.io socket per namespace, shared with the live (push)
 * layer, which carries the reconnection and the fresh token. No double connection (socket.io forces a second
 * connection when the same namespace is opened again through another Manager).
 */
export class SocketioService implements ITransport {
    public readonly type = Transport.Socketio;
    private namespace = '/';

    public constructor(
        private readonly logger: ILogger = resolve(ILogger).scopeTo('SocketioService'),
        private readonly manager: ISocketioManagerService = resolve(ISocketioManagerService),
    ) {
        this.logger.trace('constructor');
    }

    public isConnected(): boolean {
        return this.manager.isConnected(this.namespace);
    }

    /**
     * Available when the socket is connected OR a connection is in flight (the socket is worth waiting for). Without
     * a connection asked, nothing is in flight: not available, the ApiService takes the next transport. A wanted
     * connection that failed (neither connected nor in flight): not available either, without a new connection at
     * each request.
     */
    public isAvailable(): boolean {
        return this.isConnected() || this.manager.isConnecting(this.namespace);
    }

    /**
     * The server matches the channel on the url TEMPLATE (`method:/url`, exact): a query string written in the url
     * leaves it (`get:/exchanges?tradable=1` would never match `get:/exchanges`) and its params go in the message,
     * where the server reads them. The query of the request joins the message as the fields a server reads from a
     * query string (formFields: text, lists, objects), as REST gives them. The path params and the query params join
     * the body; a field of the body wins over a param of the same name (as in HTTP).
     */
    public prepareRequest(ctx: IHttpRequest): IHttpRequest {
        const [path, qs] = ctx.url.split('?');
        const written = qs
            ? Object.fromEntries(new URLSearchParams(qs))
            : {};
        const query = formFields(ctx.query ?? {});
        const body = ctx.data instanceof FormData ? this.flatten(ctx.data) : (ctx.data ?? {});
        // socketExtra travels in the message (the HTTP transport ignores it): a codec reaches the socket channel
        // without touching the body — e.g. AuthReconnectCodec's freshly refreshed __bearerToken.
        return {
            ...ctx,
            url: path,
            data: {...ctx.pathParams, ...written, ...query, ...body, ...ctx.socketExtra}
        };
    }

    /**
     * socket.io cannot carry a FormData: its fields become an object, the files are left out.
     */
    private flatten(formData: FormData): Record<string, FormDataEntryValue> {
        const fields: Record<string, FormDataEntryValue> = {};
        formData.forEach((value, key) => {
            if ((value instanceof File) === false) {
                fields[key] = value;
            }
        });
        return fields;
    }

    /**
     * The options are the socket.io-client ones (`auth` as a function for a fresh token at each handshake); the
     * manager keeps them and replays them at each reconnection. Never rejects: the backoff takes over.
     */
    public connect(namespace: string = '/', options?: SocketioOptions): Promise<void> {
        this.namespace = namespace;
        return this.manager.connect(namespace, options).then(() => undefined);
    }

    public disconnect(): void {
        this.manager.disconnect(this.namespace);
    }

    /**
     * A connection still in flight (shell and page racing at boot) is waited for before emitting; a failed
     * connection rejects the request.
     */
    public execute<T>(ctx: IHttpRequest, _responseType?: string): Promise<IHttpResponse<T>> {
        this.logger.trace('execute', ctx.method, ctx.url);

        const channel = `${ctx.method.toLowerCase()}:${ctx.url}`;
        const data = ctx.data instanceof FormData ? this.flatten(ctx.data) : (ctx.data ?? {});

        const ready = this.isConnected()
            ? Promise.resolve(true)
            : this.manager.connect(this.namespace);

        return ready.then((ok) =>
            ok === true
                ? this.manager.request<IHttpResponse<T>>(
                      this.namespace,
                      channel,
                      data,
                  )
                : Promise.reject(new Error('Socket unavailable')),
        );
    }
}
