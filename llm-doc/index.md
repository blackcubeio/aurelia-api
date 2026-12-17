# @blackcube/aurelia-api — LLM index

**Role:** the API layer of an Aurelia 2 application: `IApiService.url()` builds a request (path parameters, query,
body, format, pagination, cache), runs it through the codecs, sends it on the first available transport — HTTP (Fetch)
or Socket.IO (`<verb>:<path>` + ack) — and gives back `{ statusCode, headers, body, pagination? }`; a status ≥ 400
rejects with an `ApiRefusal`. Cross-cutting concerns (bearer, CSRF, refresh, logout, cache cleaning) are CODECS
registered once, never code in the pages.

## Package card

| | |
|---|---|
| Package | `@blackcube/aurelia-api` |
| Entry | the package root only; ES module only (`dist/index.es.js`); 19 runtime exports (`src/index.ts:19-38`, `:87`) |
| Configuration | `ApiConfiguration.customize((config) => …)` registered on the container (`src/index.ts:64-87`); singleton `IBleetConfiguration` (`src/configure.ts:46-49`) |
| Services | `IApiService`, `IHttpService`, `ISocketioService`, `ISocketioManagerService` — DI interfaces, singletons |
| Codecs | `RequestCodec`, `CsrfCodec`, `AjaxifyCodec`, `ClearCacheCodec` (static `codec`); `AuthReconnectCodec` (class, built with its config) |
| Errors | `ApiRefusal` (`src/errors/api-refusal.ts`) |
| Enums | `Transport`, `HttpStatus` (204, 400, 401, 422), `ResponseHeader` (`Retry-After`, `Vary`), `PaginationHeader`, `PaginationParam`, `PaginationDefault`; `DEFAULT_SOCKETIO_REQUEST_TIMEOUT = 5000` |
| Types | `ConfigInterface`, `CsrfConfig`, `AuthConfig`, `TransportConfig`, `SocketioOptions`, `ITransport`, `ICodec`, `CodecEntry`, `CodecWithConfig`, `IAuthReconnectConfig`, `IHttpRequest`, `IHttpResponse`, `IPathParams`, `IQueryParams`, `IQueryValue`, `IPagination`, `IPaginationConfig`, `IPaginationParams`, `IProblem`, `IProblemError` (`src/index.ts:41-62`) |
| Not exported | `ApiService`, `ApiRequestBuilder`, `Configure` (classes behind the interfaces), `ICacheConfig`, `IBuiltRequest`, `ICacheEntry`, `ICacheVary`, `extractHeader` |
| Requires | peers `aurelia`, `@aurelia/kernel`, `@aurelia/fetch-client` `^2.0.0-rc.2`, `socket.io-client` `^4.8.1` (`package.json:39-44`) |
| Servers | `@blackcube/nestjs-socketio-rest` (npm), `axum-socketio-rest` (crates.io): same protocol |
| License | BSD-3-Clause |

## Rules

- No AuthCodec in the package: the application writes the codec that puts `Authorization`, and keeps the token. The package gives `auth.refreshUrl`, `api.refreshToken()`, `AuthReconnectCodec`, `ClearCacheCodec`, `api.clearCache()`.
- Every send returns a Promise; nothing is thrown. A missing path parameter rejects (`Error: Missing path param ':name'`, `src/services/api-service.ts:103-106`, `:295-305`).
- Order out: CSRF (when `csrf.enabled`, `:264-272`) → `config.codecs` (built once, at the first request, `src/configure.ts:90-100`) → `registerGlobalCodec` codecs, `RequestCodec` first (`src/index.ts:77`) → `withInputCodec` (`src/services/api-service.ts:93-97`). Order back: pagination (`:130`) → global codecs → `withOutputCodec` (`:98-101`) → status ≥ 400 rejected (`:135-136`).
- Output codecs run BEFORE the refusal rejects: a `decode` sees the 401, the 422.
- A rejected `encode` stops the request (nothing sent).
- Transport: the available ones of `config.transports`, in order (`:189-191`); `fallback` null → the first answers, its failure rejects; a delay → replay on the next one (`:201-206`). `withTransport(t)` → that one only.
- Socket.IO available only when its namespace is connected or connecting (`src/services/socketio-service.ts:40-42`): before `connect()`, the next transport answers.
- On Socket.IO the headers of the codecs are NOT sent; the message is `{ ...pathParams, ...query written in the URL, ...formFields(ctx.query), ...body, ...socketExtra }` (`src/services/socketio-service.ts:51-65`).
- The query is `ctx.query`, an object, until the transport: HTTP writes it in the URL in PHP form — `ids[]=1`, `lines[0][sku]=x`, `filter[status]=open`, scalars as given (`true` stays `true`, no conversion: the application passes `1` for a PHP server), null/undefined/`[]` dropped (`src/helpers/form.ts`); the socket gets its fields as text (`formFields`), as a query string gives them; a list or an object reaches NestJS as is, axum-socketio-rest as its JSON text — keep to scalars on the socket. GET data joins it (data wins). A `fromForm()` body uses the same encoding.
- Cache: successes only, after the output codecs; a cache hit skips transport and codecs (`src/services/api-service.ts:113-122`). Key `api-cache:<sha256>` of method, URL, query, data, page, format; `Vary` of the answer kept in `api-cache-vary:<base>`, its headers' request values (names sorted) join the key; `Vary: *` not cached; no `crypto.subtle` (insecure context) → no cache (`:311-480`).
- The `Vary` is the application's; the package never adds one.
- `ClearCacheCodec.codec` / `api.clearCache()` empty the memory cache (static, shared by the page) and every `api-cache*` key of `sessionStorage`, nothing else (`:39-46`).
- `AuthReconnectCodec` acts only before a request, on a JWT whose `exp` is within `margin`; never on a 401; no shared refresh between concurrent requests (`src/codecs/auth-reconnect-codec.ts:57-77`).
- `refresh` of `AuthReconnectCodec` must not call `api.url()` (loop through the global codecs); `api.refreshToken()` runs outside them (`src/services/api-service.ts:152-176`).

## Parts

| File | Content | Read when |
|---|---|---|
| `requests.md` | The builder, parameters/query/body on each transport, formats, refusals, pagination, cache. | before making a request |
| `codecs.md` | `ICodec`, the chain, each codec of the package, codecs with configuration, the authentication wiring. | before writing ANY cross-cutting code |
| `transports.md` | HTTP, Socket.IO, the socket manager, push events, reconnection, fallback. | before using the socket |
| `protocol.md` | What the server must answer: channel, message, ack, auth routes, headers read, CORS. | before writing or configuring a server |
| `integration.md` | Installation, configuration, build, tests. | before plugging the package in |
| `extension.md` | Overridable points, what does not extend. | before extending |
