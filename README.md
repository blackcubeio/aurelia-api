# @blackcube/aurelia-api

Aurelia 2 API layer: a fluent request builder with codecs, cache and transport fallback,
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

        // codecs applied to every request and response (same as registerGlobalCodec)
        config.codecs = [authCodec];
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
config.get<T>(key: string): T
config.set<T>(key: string, val: T): T
config.getCsrfConfig(): CsrfConfig
config.getTransports(): Transport[]
config.getBaseUrl(transport: Transport): string
config.getRequestTimeout(transport: Transport): number
config.getTransport(type: Transport): ITransport | null
config.getAvailableTransports(): ITransport[]
```

```typescript
interface ConfigInterface {
    transports?: TransportConfig;
    baseUrl?: string;
    csrf?: CsrfConfig;
}

interface CsrfConfig {
    enabled: boolean;
    metaName: string;
    headerName: string;
}

type TransportConfig = TransportEntry | TransportEntry[];
type TransportEntry = Transport | { type: Transport; baseUrl?: string; requestTimeout?: number };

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

api.url(path: string, params?: Record<string, any>): ApiRequestBuilder
api.fetchHtml(url: string): Promise<IHttpResponse<string>>   // same as api.url(url).toText().get<string>()
```

The `:name` placeholders of the path are filled from `params`, or else from the request body. A placeholder
found in neither throws `Missing path param ':name'` before anything is sent.

Request pipeline, in this order: the CSRF codec (when `csrf.enabled`), the global codecs, the input codecs, the
cache lookup, the first available transport (an unavailable one is skipped; with a fallback delay, a failing or late
one hands over to the next; only the bound one with `withTransport()`), the global codecs (decode), the output codecs,
the rejection of an error status, the cache store (successes only).

Body and path params, the same on both transports: a placeholder filled from the body removes that field from the
body (HTTP); the params the URL does not use join the body; a body field named like a param stays as it is (the
field of the body wins). In HTTP, a request without body (GET) sends these data in the query string.

### ApiRequestBuilder

```typescript
api.url('/users/:id', { id: 42 })
    .queryString({ search: 'foo', page: 1 })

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
    .withPagination({ pageSize: 20, page: 1 })
    .withCache({ ttl: 300, storage: 'session' })   // storage: 'memory' | 'session'

    // execution
    .get<T>()
    .post<T>()
    .put<T>()
    .patch<T>()
    .delete<T>()
    .request<T>(verb)
```

Every execution method returns `Promise<IHttpResponse<T>>`. A status of 400 or more REJECTS the promise with the same
`IHttpResponse` (status, headers, decoded body), so the message of the server is read the same way as on success.
An error answered in JSON is read as JSON even when `toBlob()` / `toText()` was asked:

```typescript
interface IHttpResponse<T = any> {
    statusCode: number;
    headers: Record<string, string>;
    body: T;
    pagination?: { page: number; pageCount: number; pageSize: number; totalCount: number };
}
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
interface ICodec<TIn = any, TOut = any> {
    encode?: (ctx: IHttpRequest<TIn>) => Promise<IHttpRequest<TIn>>;
    decode?: (ctx: IHttpResponse<TOut>) => Promise<IHttpResponse<TOut>>;
}

interface IHttpRequest<T = any> {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: T;
    pathParams?: Record<string, any>;
}
```

| Codec | Effect |
|---|---|
| `RequestCodec.codec` | adds `X-Requested-With: XMLHttpRequest`; registered as a global codec by `ApiConfiguration`, there is no need to add it |
| `AjaxifyCodec.codec` | adds `X-Requested-For: Ajaxify` |
| `CsrfCodec.codec` | adds `X-CSRF-Token` from `<meta name="csrf">` |
| `CsrfCodec.fromConfig(csrfConfig)` | same, with the meta and header names of the configuration |

`CsrfCodec.fromConfig()` runs first on every request when `csrf.enabled` is true; there is no need to add it.

A codec needed on every request (an `Authorization` header, a common decoding) is registered once:

```typescript
resolve(IBleetConfiguration).registerGlobalCodec({
    encode: (ctx) => Promise.resolve({ ...ctx, headers: { ...ctx.headers, Authorization: `Bearer ${token()}` } }),
});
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
socket.connect(namespace?: string, options?: Record<string, any>): Promise<void>
socket.disconnect(): void
socket.isConnected(): boolean
socket.isAvailable(): boolean   // connected, or a connection is in flight
```

## Exports

`ApiConfiguration`, `IBleetConfiguration`, `DEFAULT_SOCKETIO_REQUEST_TIMEOUT`, `Transport`, `IApiService`,
`IHttpService`, `ISocketioService`, `ISocketioManagerService`, `RequestCodec`, `AjaxifyCodec`, `CsrfCodec`.
Types: `ConfigInterface`, `CsrfConfig`, `TransportConfig`, `ITransport`, `ICodec`, `IHttpRequest`, `IHttpResponse`,
`IPagination`.

## License

BSD-3-Clause, see [LICENSE.md](LICENSE.md).
