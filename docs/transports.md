# Transports

| Service | Transport | |
|---|---|---|
| `IHttpService` | `Transport.Http` | Fetch (`@aurelia/fetch-client`), always available |
| `ISocketioService` | `Transport.Socketio` | request / answer through the ack of a socket; available once a connection was asked |
| `ISocketioManagerService` | — | the sockets themselves: one per namespace, the reconnection, the push events |

Both are registered by `ApiConfiguration`; `config.transports` says which ones a request uses, in which order.

## Which transport answers

The transports of `config.transports` that are available, in their order: the first one sends the request.

| `fallback` | A transport that fails |
|---|---|
| `null` (default) | rejects the request |
| a delay (ms) | or does not answer within it, hands the request to the next one, which REPLAYS it — a request still running on the first one may reach the server twice |

A request overrides it with `withFallback(delay)` / `withFallback(false)`, or binds one transport with
`withTransport(type)` (no fallback). No transport available: the request is rejected (`No transport available`).

## HTTP

- The credentials of the browser are sent (`credentials: 'include'`): the HttpOnly refresh cookie reaches the server.
- The headers are those of the codecs; `Content-Type` and `Accept` come from the builder.
- POST, PUT, PATCH, DELETE send their body as JSON, a body of `fromForm()` form-encoded for PHP
  (`tags[]=a`, `address[city]=Lyon`: a PHP application reads it with its own parser), a `FormData` as multipart (the browser sets the
  boundary). The query string is written in the URL in the same PHP form (`ids[]=1`, `filter[status]=open`); GET adds
  its data to it.
- The URL is `baseUrl` + the path, `:name` filled (see [requests.md](requests.md)).
- An error answered in JSON is read as JSON whatever the format asked.

## Socket.IO

```typescript
import { resolve } from 'aurelia';
import { ISocketioService } from '@blackcube/aurelia-api';

resolve(ISocketioService).connect('/app');   // the namespace; options: those of the transport entry
```

| | |
|---|---|
| Available | when the socket of its namespace is connected or connecting; before `connect()`, never — the next transport answers |
| A request | `emit('<verb>:<path template>', message, ack)`: `get:/items/:id`, the message `{ ...path parameters, ...query, ...body, ...socketExtra }`, each value of the query as its text, as a query string gives it (a list or an object: see [the protocol](protocol.md)) |
| Its answer | the ack, `{ statusCode, headers, body }`, read as an HTTP answer (pagination, refusal, codecs) |
| No ack within `requestTimeout` | rejected: `WS request timeout (<channel>)` |
| A connection that failed | rejected: `Socket unavailable` |
| Headers of the codecs | not sent: the server reads the token of the socket, given at its handshake |
| A `FormData` | its fields only, the files are left out |
| The format asked (`toBlob()`…) | not applied: the body is what the ack carries |

`connect()` never rejects: a connection that fails is retried (see below). `disconnect()` closes it and stops the
retries.

## The socket manager and the push events

`ISocketioManagerService` holds one socket per namespace, shared by the requests and the push events — opening a
namespace twice never opens two sockets.

```typescript
import { resolve } from 'aurelia';
import { ISocketioManagerService } from '@blackcube/aurelia-api';

const sockets = resolve(ISocketioManagerService);

sockets.connect('/app', options?);                     // Promise<boolean>: connected or not
sockets.on<Quote>('/app', 'quote', (quote) => { … });  // subscribes; connects when needed
sockets.off('/app', 'quote', callback);
sockets.emit('/app', 'watch', { symbol });             // fire-and-forget; connects when needed
sockets.request<Answer>('/app', 'event', payload);     // through the ack, rejected after requestTimeout
sockets.isConnected('/app');
sockets.isConnecting('/app');
sockets.disconnect('/app');                            // or disconnect(): every namespace — the logout
```

| | |
|---|---|
| Options of a connection | those given to `connect()`, else the ones given before for this namespace, else `socketOptions` of the Socket.IO transport; always `transports: ['websocket']`, `timeout: 20000` unless overridden |
| `auth` | give it as a function, `auth: (cb) => cb({ token })`: called at each handshake, a reconnection presents the current token |
| Reconnection | every disconnection not asked is retried, without giving up: 1 s, × 1.5 at each attempt, 30 s at most, until `disconnect()` |
| Wake-up | the tab visible again or the network back: the wanted namespaces reconnect at once |
| Subscriptions | kept by the manager and attached again on every new socket: after a reconnection the server pushes its state again, the pages see nothing |
| HTTP fallback | none for the push events: they are socket only |
