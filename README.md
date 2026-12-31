# @blackcube/aurelia-api

The API layer of an Aurelia 2 application: a fluent request builder, the same request over HTTP (Fetch) or Socket.IO,
and **codecs** — the bearer token, the CSRF header, the refresh of a token, the end of a session, written once instead
of in every page. Cache (keyed by the `Vary` of the server), pagination, refusals as `ApiRefusal`.

It has no UI. `@blackcube/aurelia-kit` builds on it; it can be used on its own.

Documentation: [docs/](docs/index.md) for developers, [llm-doc/](llm-doc/index.md) for LLMs — both shipped in the
package.

## Installation

```bash
npm install @blackcube/aurelia-api
```

Peer dependencies: `aurelia` `^2.0.0-rc.2`, `@aurelia/kernel`, `@aurelia/fetch-client`, `socket.io-client` `^4.8.1`
(imported as an ES module: installed even when only HTTP is used). ESM only.

## Configuration

```typescript
import Aurelia from 'aurelia';
import { ApiConfiguration, AuthReconnectCodec, Transport } from '@blackcube/aurelia-api';

Aurelia.register(
    ApiConfiguration.customize((config) => {
        config.transports = [
            { type: Transport.Socketio, baseUrl: ORIGIN, socketOptions: { auth: (cb) => cb({ token: session.token }) } },
            { type: Transport.Http, baseUrl: `${ORIGIN}/api` },
        ];
        config.auth = { refreshUrl: '/auth/refresh' };
        config.codecs = [
            authCodec,                                                           // the application's: Authorization
            { type: AuthReconnectCodec, config: { refresh: () => session.refresh(), logout: () => session.end() } },
        ];
    })
);
```

See [docs/installation.md](docs/installation.md) for every option and [docs/codecs.md](docs/codecs.md) for the
complete authentication wiring.

## Requests

```typescript
const api = resolve(IApiService);

api.url('/items/:id', { id: 'a' }).get<Item>()
    .then((response) => {
        this.item = response.body;
    });

api.url('/users').fromJson({ email }).post<User>()
    .catch((error: unknown) => {
        if (error instanceof ApiRefusal && error.names('#/email') === true) {
            this.emailError = 'form.email.taken';
        }
    });

api.url('/items').withPagination({ currentPage: 2, limit: 20 }).withCache({ ttl: 60 }).get<Item[]>();
```

A status of 400 or more rejects with an `ApiRefusal`; a transport failure or a request that cannot be built rejects
with an `Error`. See [docs/requests.md](docs/requests.md).

The same call on each transport:

| | HTTP | Socket.IO |
|---|---|---|
| `api.url('/items/:id', { id: 12 }).get()` | `GET <baseUrl>/items/12` | `emit('get:/items/:id', { id: 12 }, ack)` |
| `api.url('/items').queryString({ status: 'open' }).get()` | `GET <baseUrl>/items?status=open` | `emit('get:/items', { status: 'open' }, ack)` |
| The answer | the HTTP response | the ack, `{ statusCode, headers, body }`, read as an HTTP response |

On the socket the channel is the path template, never the path of one resource: the server holds one channel per
route, whatever the number of ids. The application chooses the transports and their order
([docs/transports.md](docs/transports.md)); the code of the call does not change.

## Codecs

| Codec | Does |
|---|---|
| `RequestCodec.codec` | `X-Requested-With: XMLHttpRequest` — registered by `ApiConfiguration` |
| `CsrfCodec` | the token of `<meta name="csrf">` — run on every request while `csrf.enabled` |
| `AjaxifyCodec.codec` | `X-Requested-For: Ajaxify` |
| `AuthReconnectCodec` | refreshes an access token close to its expiry before the request; a long-lived socket adopts the fresh one without reconnecting |
| `ClearCacheCodec.codec` | empties the cache when its request answers — on the logout |

The bearer codec and the token store are the application's. See [docs/codecs.md](docs/codecs.md).

## Servers

| Package | |
|---|---|
| [`@blackcube/nestjs-socketio-rest`](https://www.npmjs.com/package/@blackcube/nestjs-socketio-rest) ([GitHub](https://github.com/blackcubeio/nestjs-socketio-rest)) | NestJS: the REST routes served on Socket.IO, the bearer, the refresh cookie |
| [`axum-socketio-rest`](https://crates.io/crates/axum-socketio-rest) ([GitHub](https://github.com/blackcubeio/axum-socketio-rest)) | the same for axum |

## Tests

`npm test`: Vitest in Chromium (Playwright) against three real servers — NestJS (`test/server`) and Rust
(`test/server-rust`) on both transports, PHP (`test/server-php`) on HTTP. Needs `cargo` and `php`.

## License

BSD-3-Clause, see [LICENSE.md](LICENSE.md).
