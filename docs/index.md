# Documentation — @blackcube/aurelia-api

The API layer of an Aurelia 2 application: one fluent request builder, the same request sent over HTTP (Fetch) or
Socket.IO, and **codecs** — the place where everything a request needs on its way out or its way back is written once.

## What this package gives you

```
  a page, a service
     api.url('/items/:id', { id: 'a' }).get<Item>()
            │
            │  input codecs     CSRF → config.codecs → registered codecs (RequestCodec) → codecs of the request
            │  cache            withCache(): api-cache:<sha256>, the Vary of the application
            │
            ├── Socket.IO   emit('get:/items/:id', { id: 'a' }, ack)      ← the first available transport
            └── HTTP        GET /api/items/a
            │
            │  pagination       X-Pagination-* → response.pagination
            │  output codecs    global codecs → codecs of the request
            │  status ≥ 400     rejected with an ApiRefusal; a success is cached
            ▼
     IHttpResponse { statusCode, headers, body, pagination? }
```

Three parts, usable together or apart:

- **The request** — `IApiService.url()` builds a request (path parameters, query, body, response format, pagination,
  cache) and sends it on the configured transports. The answer is an HTTP response on every transport.
- **The codecs** — functions on the way out (`encode`) and on the way back (`decode`): the bearer token, the CSRF
  header, the refresh of a token, the end of a session, the cleaning of the cache. Written once, registered once;
  the pages make plain requests.
- **The transports** — HTTP and Socket.IO, one socket per namespace kept alive by `ISocketioManagerService`, which
  also carries the push events of the server.

## Contents

| File | Topic |
|---|---|
| [installation.md](installation.md) | Install, register `ApiConfiguration`, the options |
| [requests.md](requests.md) | Build and send a request, its answer, errors, pagination, cache |
| [codecs.md](codecs.md) | The codecs of the package, writing your own, the authentication done by codecs |
| [transports.md](transports.md) | HTTP, Socket.IO, the socket manager and the push events, the fallback |
| [protocol.md](protocol.md) | What the server answers (`@blackcube/nestjs-socketio-rest`, `axum-socketio-rest`) |

## When to use what

| You want to… | Use |
|---|---|
| Call a route | `api.url('/items/:id', { id }).get<Item>()` |
| Put the bearer token on every request | a codec of the application in `config.codecs` — never a header written in a page |
| Refresh the token before it expires, on HTTP and on a long-lived socket | `AuthReconnectCodec` after that codec, `config.auth.refreshUrl` |
| End the session on a 401 | a global codec of the application, its `decode` reading the status |
| Empty the cache at the logout | `ClearCacheCodec.codec` on the logout request |
| Send the CSRF token | nothing: `<meta name="csrf">` is read on every request |
| Show the errors of a form under their field | `ApiRefusal.names('#/email')` in the `catch` |
| Page a list | `withPagination({ currentPage, limit })`, `response.pagination` |
| Cache an answer | `withCache({ ttl })`; the server sets `Vary` on an answer that depends on the user or the language |
| Talk over the socket, HTTP when it is down | `config.transports = [Socketio, Http]`, `ISocketioService.connect(namespace)` |
| Receive the push events of the server | `ISocketioManagerService.on(namespace, event, callback)` |
| Send headers of the API on a request it does not make (an upload library) | `api.encodeHeaders()` |

## Conventions

- **Cross-cutting means codec.** A header, a token, a refresh, a logout, a decoding shared by several requests is a
  codec registered once. A page that writes `Authorization`, catches a 401 to log out or refreshes a token is code
  that belongs in a codec.
- **One request, two transports.** The same call gives the same answer on HTTP and on Socket.IO, when the server
  serves its routes on both (`@blackcube/nestjs-socketio-rest`, `axum-socketio-rest`).
- **The answer is an HTTP response.** `{ statusCode, headers, body, pagination? }`, whatever the transport.
- **A promise, always.** A refusal (status ≥ 400) rejects with an `ApiRefusal`; a failure of the transport or a
  request that cannot be built rejects with an `Error`. Nothing is thrown.
- **The application owns its session.** The package has no token storage and no `AuthCodec`: it gives the hooks
  (`auth.refreshUrl`, `refreshToken()`, `AuthReconnectCodec`, `ClearCacheCodec`), the application keeps the token.
