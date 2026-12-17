# Protocol

What the client sends and what it expects back. `@blackcube/nestjs-socketio-rest` (NestJS) and `axum-socketio-rest`
(axum) serve it; any server that answers the same can be used.

## Socket.IO

| | |
|---|---|
| Handshake | `auth: { token }`: the access token, read by the server to admit the socket |
| Channel | `<verb>:<path>`, the verb in lowercase, the path template without the prefix of the server: `get:/items/:id`, `post:/items` |
| Message | one object: the path parameters, the query (each value as its text, as a query string gives it), the body, and `__bearerToken` right after a refresh |
| Ack | `{ statusCode, headers, body }`: the answer REST would have given |
| `__bearerToken` | a refreshed access token (`AuthReconnectCodec`): the server checks it and adopts it for the socket before serving the message |

The server takes the path parameters out of the message; the rest is the query of a GET, the body of the other verbs.

A list or an object in the query is the form of PHP, written for HTTP (PHP has no socket): on the socket, NestJS
receives it as it is, axum as its JSON text. Keep the query of a socket request to scalars.

## HTTP

| Request | Answer expected |
|---|---|
| any route, `Authorization: Bearer <token>` | the route; `401` without a valid token |
| `POST <auth.refreshUrl>`, cookie `refreshToken` | `200 { token }`; `401` when the cookie is missing or refused |
| `POST <prefix>/auth/logout` | `200`, the cookie cleared |
| the login of the application | sets the `refreshToken` cookie (HttpOnly) and answers the access token |

## Headers the client reads

| Header | Read by |
|---|---|
| `Content-Type` | the format of an answer without format asked; an error in `application/json` or `+json` read as JSON |
| `X-Pagination-Total-Count`, `-Limit`, `-Current-Page`, `-Total-Pages` | `response.pagination` |
| `Vary` | the cache: one entry per value of the headers it names; `*`: not cached |
| `Retry-After` | `ApiRefusal.retryAfter` |

A client on another origin sees only the headers the CORS of the server exposes: list `X-Pagination-*` and `Vary` in
its exposed headers (`exposedHeaders` of `enableCors` in NestJS, `expose_headers` of the `CorsLayer` in axum). The CORS
must also allow the credentials, with an explicit origin, for the refresh cookie. On the socket, the ack carries the
headers the route set: nothing to expose.

**`Vary` is set by the application**, on the routes whose answer depends on the user (`Vary: Authorization`) or the
language (`Vary: Accept-Language`). Neither the client nor the bridges add one.

## Errors

A refusal is any status of 400 or more. Its body, when it is a problem (RFC 9457, `application/problem+json`), gives
the invalid fields:

```json
{
    "type": "about:blank",
    "title": "Unprocessable Content",
    "status": 422,
    "detail": "Invalid fields.",
    "instance": "/api/items",
    "errors": [{ "pointer": "#/email", "detail": "taken" }]
}
```

`ApiRefusal.errors` takes `errors`; `names('#/email')` and `says('taken')` read it for a 422.
