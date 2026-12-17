# aurelia-api — Extension

## Extension points

| Where | Member | Use |
|---|---|---|
| codecs | `config.codecs` (`ICodec` or `{ type, config }`) | every request and answer: bearer, language, tenant, common decoding, 401 handling |
| | `IBleetConfiguration.registerGlobalCodec(codec)` | the same, at run time, after `config.codecs` |
| | `withInputCodec` / `withOutputCodec` | one request |
| | `socketExtra` on the context | carry a field in the socket message without touching the body (`AuthReconnectCodec` does it) |
| authentication | `IAuthReconnectConfig.refresh`, `.logout`, `.margin` | the application's token store and end of session |
| transports | `IBleetConfiguration.registerTransportInterface(type, iface)` | replace the implementation of `Http` or `Socketio` by an `ITransport` |
| | `socketOptions` of the Socket.IO entry, or `connect(ns, options)` | any `socket.io-client` option (`auth`, `path`, `query`…) |
| cache | `Vary` on the server's answers | variants per user, language… |
| | `api.clearCache()`, `ClearCacheCodec.codec` | empty it |
| pagination | `config.pagination` | the names of the query parameters of the page asked |
| CSRF | `config.csrf` | meta name, header name, disable |

```typescript
interface ITransport {
    readonly type: Transport;
    isAvailable(): boolean;
    prepareRequest(ctx: IHttpRequest): IHttpRequest;
    execute<T>(ctx: IHttpRequest, responseType?: string): Promise<IHttpResponse<T>>;
}
```

## Not extensible

| Element | Reason |
|---|---|
| the order of the chain | fixed in `ApiService.execute` (`src/services/api-service.ts:81-144`) |
| the cache key and storages | private methods of `ApiService`; storages `session` and `memory` only |
| the transport kinds | `Transport` has `Http` and `Socketio`; an `ITransport` replaces one of them |
| the pagination headers | `PaginationHeader` (Yii3 names) is an enum |
| `ApiRequestBuilder`, `ApiService`, `Configure` | not exported as classes; reach them through `IApiService`, `IBleetConfiguration` |
| reconnection delays | `1000` ms × 1.5, max `30000` ms, constants of the manager |
| the reserved field | `__bearerToken`, a constant shared with the bridges |
