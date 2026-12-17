# aurelia-api — Codecs

Files: `src/interfaces/api.ts` (`ICodec`, `IHttpRequest`, `CodecWithConfig`), `src/configure.ts` (global codecs),
`src/services/api-service.ts:81-144` (chain), `src/codecs/*.ts`.

**Rule for an LLM writing an application:** a header, a token, a refresh, a logout, a decoding shared by several
requests is a codec in `config.codecs` (or `registerGlobalCodec`, or `withInputCodec`/`withOutputCodec`). Never write
`Authorization` in a page, never catch a 401 in a page to log out, never refresh a token by hand, never reconnect a
socket after a refresh.

## Contract

```typescript
interface ICodec<TIn extends object = object, TOut = unknown> {
    encode?: (ctx: IHttpRequest<TIn>) => Promise<IHttpRequest<TIn>>;
    decode?: (ctx: IHttpResponse<TOut>) => Promise<IHttpResponse<TOut>>;
}
interface IHttpRequest<T extends object = object> {
    url: string; method: string; headers: Record<string, string>; data?: T; pathParams?: IPathParams;
    query?: IQueryParams;                    // the query string as an object: read and change it here, never in `url`
    socketExtra?: Record<string, unknown>;   // merged into the socket message, ignored by HTTP
}
interface CodecWithConfig { type: new (config: never) => ICodec; config: unknown; }
type CodecEntry = ICodec | CodecWithConfig;
```

`src/interfaces/api.ts:46-79`. Return a new context (spread). A rejected `encode` rejects the request, nothing sent.

## Chain

| Step | Source | Ref |
|---|---|---|
| out 1 | `CsrfCodec.fromConfig(csrf)` when `csrf.enabled` (default true) | `src/services/api-service.ts:264-272` |
| out 2 | `config.codecs`, built once at the first request (`container.invoke(type, [config])`) | `src/configure.ts:90-100`, `:203-214` |
| out 3 | `registerGlobalCodec()` codecs: `RequestCodec.codec` first | `src/index.ts:77` |
| out 4 | `withInputCodec()` | `src/services/api-service.ts:94-97` |
| — | cache lookup, transport | |
| back 1 | pagination from headers | `:130` |
| back 2 | `config.codecs` + registered (decode) | `:98-101` |
| back 3 | `withOutputCodec()` | |
| back 4 | status ≥ 400 → reject `ApiRefusal`; else cache store | `:135-139` |

Output codecs see refusals. A cache hit runs no codec on the way back.

## Codecs of the package

| Codec | Effect | Ref |
|---|---|---|
| `RequestCodec.codec` | `X-Requested-With: XMLHttpRequest`; registered by `ApiConfiguration` | `src/codecs/request-codec.ts` |
| `CsrfCodec.codec` | `X-CSRF-Token` from `<meta name="csrf">`; no meta → unchanged | `src/codecs/csrf-codec.ts:6-21` |
| `CsrfCodec.fromConfig(c)` | the same with `c.metaName`, `c.headerName`; run first automatically | `:23-40` |
| `AjaxifyCodec.codec` | `X-Requested-For: Ajaxify` | `src/codecs/ajaxify-codec.ts` |
| `ClearCacheCodec.codec` | `decode`: `ApiService.clearCache()`, answer unchanged — on success and refusal | `src/codecs/clear-cache-codec.ts:10-15` |
| `AuthReconnectCodec` | see below; give it as `{ type: AuthReconnectCodec, config }` | `src/codecs/auth-reconnect-codec.ts` |

## `AuthReconnectCodec`

```typescript
interface IAuthReconnectConfig {
    refresh?: () => Promise<string>;   // resolve with the fresh token; default api.refreshToken(); MUST NOT use api.url()
    logout?: () => void;               // called when the refresh fails, before the request is rejected
    margin?: number;                   // ms, default 60 000
}
```

| Case | Behaviour | Ref |
|---|---|---|
| no `Authorization: Bearer` (header `Authorization` or `authorization`) | unchanged | `:80-85` |
| token not a JWT, no numeric `exp` | unchanged (signature never checked) | `:14-28` |
| `Date.now() < exp − margin` | unchanged | `:62-64` |
| else | `refresh()` → `Authorization: Bearer <fresh>` and `socketExtra.__bearerToken = <fresh>` | `:66-69`, `:88-100` |
| refresh rejects | `logout()` if given, then reject with that error | `:70-75` |
| answer 401 | nothing (no replay, by decision) | |
| concurrent requests near expiry | one refresh each (not shared) | |
| default `refresh` | `api.refreshToken()`: the fresh token is NOT kept by anyone — give a `refresh` that keeps it | `:66` |

Position: AFTER the codec that puts the bearer, in `config.codecs`. Built with `resolve(IApiService)`.

## Wiring of an application (measured in `test/api.spec.ts`)

```typescript
const au = new Aurelia();
const session = (): ISessionService => au.container.get(ISessionService);   // the application's token store

au.register(ApiConfiguration.customize((config) => {
    config.auth = { refreshUrl: '/auth/refresh' };
    config.transports = [
        { type: Transport.Socketio, baseUrl: ORIGIN, socketOptions: { auth: (cb) => cb({ token: session().token }) } },
        { type: Transport.Http, baseUrl: `${ORIGIN}/api` },
    ];
    config.codecs = [
        { encode: (ctx) => Promise.resolve(session().token === null ? ctx : { ...ctx, headers: { ...ctx.headers, Authorization: `Bearer ${session().token}` } }) },
        { type: AuthReconnectCodec, config: { refresh: () => session().refresh(), logout: () => session().end() } },
        { type: AuthLogoutCodec, config: { loginRoute: 'login' } },   // the application's: decode, 401 → session().end()
    ];
}));
// session.refresh(): api.refreshToken().then((t) => { this.token = t; return t; })
// session.end(): token = null; ISocketioManagerService.disconnect(); api.clearCache()
// logout request: api.url('/auth/logout').withOutputCodec(ClearCacheCodec.codec).post()
```

Measured: an HTTP request with a token 30 s from expiry → one refresh, the request carries the fresh token; the same
on a connected socket → the server's `/me` answers with the fresh token, the socket still connected; refresh refused
(cookie cleared by logout) → `logout` called, request rejected with `ApiRefusal` 401.
