# Installation

## npm

```bash
npm install @blackcube/aurelia-api
```

Peer dependencies: `aurelia` `^2.0.0-rc.2`, `@aurelia/kernel`, `@aurelia/fetch-client`, `socket.io-client` `^4.8.1` —
the last one is imported as an ES module, so it must be installed even when only HTTP is used.

The package is ESM only (`dist/index.es.js`).

## Register the configuration

Once, at the start of the application. `ApiConfiguration` registers the HTTP and Socket.IO transports and the global
codec `RequestCodec`; `customize()` sets the options.

```typescript
import Aurelia from 'aurelia';
import { ApiConfiguration, Transport } from '@blackcube/aurelia-api';

Aurelia.register(
    ApiConfiguration.customize((config) => {
        config.transports = { type: Transport.Http, baseUrl: '/api' };
    })
);
```

`@blackcube/aurelia-kit` users register `BleetConfiguration` instead: it calls `ApiConfiguration` itself and takes
the same `customize()` callback.

## Options

| Option | Default | |
|---|---|---|
| `transports` | `Transport.Http` | one transport, or a list in order of preference — see below |
| `baseUrl` | `''` | the base URL of a transport that gives none |
| `csrf` | `{ enabled: true, metaName: 'csrf', headerName: 'X-CSRF-Token' }` | the CSRF header, read from `<meta name="csrf" content="…">` |
| `fallback` | `null` | `null`: the first available transport answers; a delay (ms): a transport that fails or does not answer within it hands the request to the next one |
| `codecs` | `[]` | the codecs of every request and every answer — see [codecs.md](codecs.md) |
| `pagination` | `{ currentPageParam: 'page', limitParam: 'per-page' }` | the query parameters of the page asked |
| `auth` | none | `{ refreshUrl }`: where `refreshToken()` and `AuthReconnectCodec` refresh the access token |

### Transports

```typescript
// one transport
config.transports = Transport.Http;

// one transport with its settings
config.transports = { type: Transport.Http, baseUrl: '/api' };

// the socket first, HTTP when it is not available
config.transports = [
    {
        type: Transport.Socketio,
        baseUrl: 'https://api.example.com',
        requestTimeout: 120000,
        socketOptions: { auth: (cb) => cb({ token: session.token }) },
    },
    { type: Transport.Http, baseUrl: 'https://api.example.com/api' },
];
```

| Setting of a transport | |
|---|---|
| `type` | `Transport.Http` or `Transport.Socketio` |
| `baseUrl` | HTTP: prefixed to the path (`/api` + `/items`); Socket.IO: the origin, the namespace is added at the connection |
| `requestTimeout` | Socket.IO: how long a request waits for the ack, 5 000 ms by default (`DEFAULT_SOCKETIO_REQUEST_TIMEOUT`) |
| `socketOptions` | Socket.IO: the `socket.io-client` options of a connection opened without its own; give `auth` as a FUNCTION, called at each handshake, so a reconnection presents the current token |

The Socket.IO transport is available once a connection was asked (`ISocketioService.connect(namespace)`); before
that, the next transport answers. See [transports.md](transports.md).

## The configuration at run time

```typescript
import { resolve } from 'aurelia';
import { IBleetConfiguration } from '@blackcube/aurelia-api';

const config = resolve(IBleetConfiguration);

config.registerGlobalCodec(codec);                 // a codec on every request, after those of config.codecs
config.registerTransportInterface(type, iface);    // replaces the implementation of a transport
config.get('fallback');
config.set('fallback', 5000);
```

`getConfig()`, `getCsrfConfig()`, `getFallback()`, `getRefreshUrl()`, `getGlobalCodecs()`, `getPaginationParams()`,
`getTransports()`, `getBaseUrl(transport)`, `getRequestTimeout(transport)`, `getSocketOptions(transport)`,
`getTransport(type)` and `getAvailableTransports()` read it.
