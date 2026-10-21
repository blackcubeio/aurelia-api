# @blackcube/aurelia-api

Aurelia 2 API layer: a fluent request builder with codecs, cache, pagination and transport fallback,
over HTTP (Fetch) and Socket.io.

It has no UI. `@blackcube/aurelia-kit` builds on it, and it can be used on its own.

## Installation

```bash
npm install @blackcube/aurelia-api
```

Peer dependencies: `aurelia` `^2.0.0-rc.2`, `@aurelia/kernel`, `@aurelia/fetch-client`, `socket.io-client` `^4.8.1`
(imported as an ES module, so it must be installed even when only HTTP is used).

The package is ESM only (`dist/index.es.js`, built by Vite in library mode).

## Configuration

Register `ApiConfiguration` once. It registers the HTTP and Socket.io transports; `config.transports` says which
ones are used, in which order.

```typescript
import Aurelia from 'aurelia';
import { ApiConfiguration, Transport } from '@blackcube/aurelia-api';

Aurelia.register(
    ApiConfiguration.customize((config) => {
        // one transport
        config.transports = Transport.Http;

        // one transport with its base URL
        config.transports = { type: Transport.Http, baseUrl: '/api' };

        // several transports: the first available one answers; see fallback for the replay on the next one
        config.transports = [
            {
                type: Transport.Socketio,
                baseUrl: 'ws://localhost:3000',
                requestTimeout: 120000,
                // options of a socket opened by a request, on() or emit(); auth as a function: fresh token at each handshake
                socketOptions: { auth: (cb) => cb({ token: localStorage.getItem('token') }) },
            },
            { type: Transport.Http, baseUrl: '/api' },
        ];

        // global base URL (used when a transport has none)
        config.baseUrl = '/api';

        // CSRF header, read from <meta name="csrf" content="..."> (these are the defaults)
        config.csrf = { enabled: true, metaName: 'csrf', headerName: 'X-CSRF-Token' };

        // fallback: null (default) = the first available transport answers, its failure rejects the request;
        // 5000 = a transport that fails or does not answer within 5 s hands the request over to the next one
        config.fallback = null;

        // codecs applied to every request and response (same as registerGlobalCodec): a codec as it is, or a codec
        // built by the container with its configuration (see Codecs)
        config.codecs = [
            { type: AuthCodec, config: { storageKey: 'app:access' } },
        ];

        // names of the query parameters of the page asked by withPagination() (these are the defaults)
        config.pagination = { currentPageParam: 'page', limitParam: 'per-page' };
    })
);
```

`@blackcube/aurelia-kit` users register `BleetConfiguration` instead: it calls `ApiConfiguration` itself
and takes the same `customize()` callback.

### requestTimeout (Socket.io only)

A request sent on the socket waits `requestTimeout` ms for the server ack, then it is rejected. Default:
`DEFAULT_SOCKETIO_REQUEST_TIMEOUT` (5 000 ms).

### fallback

Without fallback (`null`, the default), a request is sent on the first available transport only. With a delay, a
transport that fails or does not answer within it hands the request over to the next one, which REPLAYS it: a
request still running on the first transport may then reach the server twice. A request overrides the
configuration with `withFallback(delay)` or `withFallback(false)`.

### IBleetConfiguration

The configuration singleton. Besides the options above:

```typescript
const config = resolve(IBleetConfiguration);
config.registerGlobalCodec(codec: ICodec): void   // applied to every request and response, see Codecs
config.registerTransportInterface(type, iface)     // replaces a transport implementation
```

```typescript
import { resolve } from 'aurelia';
import { IBleetConfiguration } from '@blackcube/aurelia-api';

const config = resolve(IBleetConfiguration);

config.getConfig(): ConfigInterface
config.get<K extends keyof ConfigInterface>(key: K): ConfigInterface[K]
config.set<K extends keyof ConfigInterface>(key: K, val: ConfigInterface[K]): ConfigInterface[K]
config.getCsrfConfig(): CsrfConfig
config.getFallback(): number | null
config.getGlobalCodecs(): ICodec[]                 // the codecs of the configuration (built once), then the registered ones
config.getPaginationParams(): Required<IPaginationParams>
config.getTransports(): Transport[]
config.getBaseUrl(transport: Transport): string
config.getRequestTimeout(transport: Transport): number
config.getSocketOptions(transport: Transport): SocketioOptions
config.getTransport(type: Transport): ITransport | null
config.getAvailableTransports(): ITransport[]
```

```typescript
interface ConfigInterface {
    transports?: TransportConfig;
    baseUrl?: string;
    csrf?: CsrfConfig;
    fallback?: number | null;
    codecs?: CodecEntry[];
    pagination?: IPaginationParams;
}

interface CsrfConfig {
    enabled: boolean;
    metaName: string;
    headerName: string;
}

interface IPaginationParams {
    currentPageParam?: string;   // default: 'page'
    limitParam?: string;         // default: 'per-page'
}

type TransportConfig = TransportEntry | TransportEntry[];
type TransportEntry = Transport | { type: Transport; baseUrl?: string; requestTimeout?: number; socketOptions?: SocketioOptions };
type SocketioOptions = Partial<ManagerOptions & SocketOptions>;   // the socket.io-client options

enum Transport {
    Socketio = 'socketio',
    Http = 'http',
}
```

## IApiService

```typescript
import { resolve } from 'aurelia';
import { IApiService } from '@blackcube/aurelia-api';

const api = resolve(IApiService);

api.url(path: string, params?: IPathParams): ApiRequestBuilder
api.fetchHtml(url: string): Promise<IHttpResponse<string>>   // same as api.url(url).toText().get<string>()
api.encodeHeaders(): Promise<Record<string, string>>        // the headers the CSRF and global codecs put on a request
```

The `:name` placeholders of the path are filled from `params`, or else from the request body. A placeholder
found in neither throws `Missing path param ':name'` before anything is sent.

`encodeHeaders()` is for a request that does not go through the `ApiService` (an upload by Resumable.js): it carries
the same headers (`Authorization`, CSRF…) as the requests of the API.

Request pipeline, in this order: the CSRF codec (when `csrf.enabled`), the global codecs, the input codecs, the
cache lookup, the first available transport (an unavailable one is skipped; with a fallback delay, a failing or late
one hands over to the next; only the bound one with `withTransport()`), the pagination read from the headers, the
global codecs (decode), the output codecs, the rejection of an error status with its `ApiRefusal`, the cache store
(successes only).

Body and path params, the same on both transports: a placeholder filled from the body removes that field from the
body (HTTP); the params the URL does not use join the body; a body field named like a param stays as it is (the
field of the body wins). In HTTP, a request without body (GET) sends these data in the query string.

### ApiRequestBuilder

```typescript
api.url('/users/:id', { id: 42 })
    .queryString({ search: 'foo' })

    // request body
    .fromJson(data?)            // Content-Type: application/json (default)
    .fromForm(data?)            // Content-Type: application/x-www-form-urlencoded
    .fromMultipart(formData?)   // multipart/form-data

    // response format
    .toJson()                   // Accept: application/json (default)
    .toText()
    .toBlob()
    .toXls()
    .toArrayBuffer()

    // codecs: encode() runs on the request before sending, decode() on the response
    .withInputCodec(codec)
    .withOutputCodec(codec)

    // options
    .withTransport(Transport.Http)   // this transport only, no fallback (HttpOnly cookie refresh, file bytes)
    .withFallback(5000)              // replay on the next transport after 5 s; withFallback(false): no fallback
    .withPagination({ currentPage: 2, limit: 20 })   // ?page=2&per-page=20; a value left out is not sent
    .withCache({ ttl: 300, storage: 'session' })   // storage: 'memory' | 'session'

    // execution
    .get<T>()
    .post<T>()
    .put<T>()
    .patch<T>()
    .delete<T>()
    .request<T>(verb)
```

Every execution method returns `Promise<IHttpResponse<T>>`:

```typescript
interface IHttpResponse<T = unknown> {
    statusCode: number;
    headers: Record<string, string>;
    body: T;
    pagination?: IPagination;
}

type IPathParams = Record<string, string | number>;
type IQueryParams = Record<string, string | number | boolean | null | undefined>;   // null and undefined are left out
```

### Errors: ApiRefusal

A status of 400 or more REJECTS the promise with an `ApiRefusal`, an `Error` that carries the status, the
`Retry-After` (seconds) and the `errors` of a problem (RFC 9457). An error answered in JSON — `application/json` or a
`+json` type such as `application/problem+json` — is read as JSON even when `toBlob()` / `toText()` was asked, so its
`errors` are kept. A transport that fails (socket timeout, network) rejects with a plain `Error`.

```typescript
class ApiRefusal extends Error {
    readonly statusCode: number;
    readonly retryAfter: number;
    readonly errors: IProblemError[];      // { pointer: '#/email', detail: '…' }

    names(pointer: string): boolean        // a 422 naming this field
    says(detail: string): boolean          // a 422 saying this of a field

    static convertResponse(response: IHttpResponse): ApiRefusal
    static extractBody<T>(response: IHttpResponse<T>, expected: number): T          // any other status is a refusal
    static extractText(response: IHttpResponse<string>, expected: number): string
    static noContent(response: IHttpResponse<string>): void                         // a 204 expected
}
```

```typescript
api.url('/users')
    .fromJson({ email })
    .post<User>()
    .catch((error: unknown) => {
        if (error instanceof ApiRefusal && error.names('#/email')) {
            // the field email was refused
        }
    });
```

### Pagination

The pagination of a list is read from its response headers, Yii3's (`yiisoft/http`, `Header::X_PAGINATION_*`), on both
transports and whatever their case; a response without `X-Pagination-Total-Count` has no `pagination`:

| Header | `response.pagination` |
|---|---|
| `X-Pagination-Limit` | `limit` |
| `X-Pagination-Current-Page` | `currentPage` |
| `X-Pagination-Total-Pages` | `totalPages` |
| `X-Pagination-Total-Count` | `totalCount` |

```typescript
api.url('/users')
    .withPagination({ currentPage: 2, limit: 20 })
    .get<User[]>()
    .then((response) => {
        this.users = response.body;
        this.totalPages = response.pagination?.totalPages ?? 1;
    });
```

### Examples

```typescript
api.url('/users').get<User[]>()
    .then((response) => {
        this.users = response.body;
    });

api.url('/users')
    .fromJson({ name: 'John', email: 'john@example.com' })
    .post<User>();

api.url('/upload')
    .fromMultipart(formData)
    .post<UploadResult>();

api.url('/products')
    .withCache({ ttl: 60, storage: 'session' })
    .get<Product[]>();
```

## Codecs

A codec transforms the request (`encode`) and/or the response (`decode`):

```typescript
interface ICodec<TIn extends object = object, TOut = unknown> {
    encode?: (ctx: IHttpRequest<TIn>) => Promise<IHttpRequest<TIn>>;
    decode?: (ctx: IHttpResponse<TOut>) => Promise<IHttpResponse<TOut>>;
}

interface IHttpRequest<T extends object = object> {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: T;
    pathParams?: IPathParams;
}
```

| Codec | Effect |
|---|---|
| `RequestCodec.codec` | adds `X-Requested-With: XMLHttpRequest`; registered as a global codec by `ApiConfiguration`, there is no need to add it |
| `AjaxifyCodec.codec` | adds `X-Requested-For: Ajaxify` |
| `CsrfCodec.codec` | adds `X-CSRF-Token` from `<meta name="csrf">` |
| `CsrfCodec.fromConfig(csrfConfig)` | same, with the meta and header names of the configuration |

`CsrfCodec.fromConfig()` runs first on every request when `csrf.enabled` is true; there is no need to add it.

A codec needed on every request (an `Authorization` header, a common decoding) is registered once, as it is:

```typescript
resolve(IBleetConfiguration).registerGlobalCodec({
    encode: (ctx) => Promise.resolve({ ...ctx, headers: { ...ctx.headers, Authorization: `Bearer ${token()}` } }),
});
```

### A codec with its configuration

A codec that needs services is a class: `config.codecs` takes it with its configuration, and the container builds it
once, at the first request, with the configuration as first argument; the container is active while it builds, so the
constructor resolves its services by `resolve()`:

```typescript
interface CodecWithConfig {
    type: new (config: never) => ICodec;
    config: unknown;
}

type CodecEntry = ICodec | CodecWithConfig;
```

```typescript
export class AuthCodec implements ICodec {
    public constructor(
        private readonly config: { storageKey: string },
        private readonly storage: IStorageService = resolve(IStorageService),
    ) {
    }

    public encode = (ctx: IHttpRequest): Promise<IHttpRequest> => {
        return Promise.resolve({
            ...ctx,
            headers: { ...ctx.headers, Authorization: `Bearer ${this.storage.load(this.config.storageKey)}` },
        });
    };
}

// in ApiConfiguration.customize()
config.codecs = [{ type: AuthCodec, config: { storageKey: 'app:access' } }];
```

## Transports

| Service | Transport | Notes |
|---|---|---|
| `IHttpService` | `Transport.Http` | Fetch, `credentials: include` (the headers come from the codecs); registered by `ApiConfiguration` |
| `ISocketioService` | `Transport.Socketio` | one socket per namespace, managed by `ISocketioManagerService`; registered by `ApiConfiguration` |

```typescript
interface ITransport {
    readonly type: Transport;
    isAvailable(): boolean;
    prepareRequest(ctx: IHttpRequest): IHttpRequest;
    execute<T>(ctx: IHttpRequest, responseType?: string): Promise<IHttpResponse<T>>;
}
```

`ISocketioService`:

```typescript
socket.connect(namespace?: string, options?: SocketioOptions): Promise<void>
socket.disconnect(): void
socket.isConnected(): boolean
socket.isAvailable(): boolean   // connected, or a connection is in flight
```

## Exports

`ApiConfiguration`, `IBleetConfiguration`, `DEFAULT_SOCKETIO_REQUEST_TIMEOUT`, `Transport`, `IApiService`,
`IHttpService`, `ISocketioService`, `ISocketioManagerService`, `RequestCodec`, `AjaxifyCodec`, `CsrfCodec`,
`ApiRefusal`, `HttpStatus`, `ResponseHeader`, `PaginationHeader`, `PaginationParam`, `PaginationDefault`.
Types: `ConfigInterface`, `CsrfConfig`, `TransportConfig`, `SocketioOptions`, `ITransport`, `ICodec`, `CodecEntry`,
`CodecWithConfig`, `IHttpRequest`, `IHttpResponse`, `IPathParams`, `IQueryParams`, `IPagination`, `IPaginationConfig`,
`IPaginationParams`, `IProblem`, `IProblemError`.

## License

BSD-3-Clause, see [LICENSE.md](LICENSE.md).
