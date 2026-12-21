# aurelia-api — Protocol

What the client sends and expects. Served by `@blackcube/nestjs-socketio-rest` (NestJS) and `axum-socketio-rest`
(axum); their `llm-doc/protocol.md` is the server side of the same table.

## Socket.IO

| | |
|---|---|
| URL | `getBaseUrl(Socketio) + namespace` (`src/services/socketio-manager-service.ts:83`) |
| Handshake | `auth` of the socket options; with the bridges: `{ token }` → `admit` |
| Channel | `<verb>:<path template>`, verb lowercase, no server prefix: `get:/items/:id` (`src/services/socketio-service.ts:100`) |
| Message | `{ ...pathParams, ...query, ...body, ...socketExtra }`, each query value as its text (a list or an object, PHP form: NestJS gets it as is, axum-socketio-rest as its JSON text — keep to scalars on the socket); the bridge takes `:name` out, the rest is the query of a GET, the body of the other verbs |
| `socketExtra.__bearerToken` | set by `AuthReconnectCodec` after a refresh; the bridge verifies and adopts it before serving, then removes it |
| Ack | `{ statusCode, headers, body }` → treated as an HTTP answer |

The literal `__bearerToken` is shared by convention (`BEARER_FIELD` in `src/codecs/auth-reconnect-codec.ts:7`,
`SOCKET_BEARER_FIELD` in the bridges).

## HTTP

| Request | Expected | Client side |
|---|---|---|
| any route, `Authorization: Bearer` (from the application's codec) | the route; 401 without a valid token | |
| `POST <auth.refreshUrl>`, `Cookie: refreshToken` (credentials included) | `200 { token }`; `401 no_refresh` / `invalid_refresh` | `api.refreshToken()` |
| `POST <prefix>/auth/logout` | `200 { ok: true }`, cookie cleared | `ClearCacheCodec.codec` on it |
| login of the application | sets the HttpOnly `refreshToken` cookie, answers the access token | the application keeps the token |

## Headers read

| Header | Use | Ref |
|---|---|---|
| `Content-Type` | `auto` format; error JSON (`application/json`, `+json`) parsed as JSON, an empty or non-JSON error body kept as `null` or text | `src/services/http-service.ts:146-212` |
| `X-Pagination-*` | `response.pagination` | `src/services/api-service.ts:278-293` |
| `Vary` | cache variants; `*` not cached | `:445-463` |
| `Retry-After` | `ApiRefusal.retryAfter` | `src/errors/api-refusal.ts:26` |

Cross-origin: the server's CORS must expose `X-Pagination-*` and `Vary` (else the browser hides them) and allow
credentials with an explicit origin (cookie). Socket acks carry the route's headers, no CORS involved.

`Vary` is set by the application's routes (`Vary: Authorization`, `Vary: Accept-Language`); neither the client nor the
bridges add one. Note: the CORS adds its own names — `Vary: Origin` (NestJS), `Vary: origin,
access-control-request-method, access-control-request-headers` (tower-http `CorsLayer`, in a second `Vary` header) —
harmless: not request headers the codecs see, one variant.

## Refusal body

RFC 9457 problem: `{ type, title, status, detail, instance, errors?: [{ pointer: '#/field', detail }] }` (`IProblem`,
`src/interfaces/api.ts:85-100`). Only `errors` is read.

## Tested against

Three servers with the same routes, JWT-shaped access tokens with `exp`, the refresh cookie:

- `test/server/main.ts`: NestJS 12 with `@blackcube/nestjs-socketio-rest`, its routes on REST and on the namespace
  `/test`, `SocketIOBearerGuard` as `APP_GUARD`;
- `test/server-rust/src/main.rs`: axum 0.8 with `axum-socketio-rest`, its routes on REST and on the namespace `/test`,
  `bearer_guard` as route layer;
- `test/server-php/router.php`: plain PHP under `php -S`, REST only.

On NestJS and Rust, the same requests are run on both transports and must give the same answers.
