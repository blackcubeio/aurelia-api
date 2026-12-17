# aurelia-api — Integration

## Split

- Package: the request builder, the transports, the socket manager, the codecs of the package, `ApiRefusal`, the
  cache. No storage of a token, no router, no UI.
- Application: registers `ApiConfiguration.customize()`; writes its bearer codec and its token store; wires
  `AuthReconnectCodec` with a `refresh` that keeps the fresh token; writes its 401 codec if it wants one; calls
  `ISocketioService.connect(namespace)` once logged in; puts `ClearCacheCodec.codec` on its logout.

## Installation

```bash
npm install @blackcube/aurelia-api
```

Peers: `aurelia`, `@aurelia/kernel`, `@aurelia/fetch-client` `^2.0.0-rc.2`, `socket.io-client` `^4.8.1` (always needed:
imported statically). `@blackcube/aurelia-kit` registers it through `BleetConfiguration`.

## Configuration

```typescript
Aurelia.register(ApiConfiguration.customize((config) => {
    config.transports = [{ type: Transport.Socketio, baseUrl: ORIGIN, socketOptions: { auth: (cb) => cb({ token }) } }, { type: Transport.Http, baseUrl: `${ORIGIN}/api` }];
    config.baseUrl = '';                       // used by a transport without baseUrl
    config.csrf = { enabled: true, metaName: 'csrf', headerName: 'X-CSRF-Token' };
    config.fallback = null;                    // or ms
    config.codecs = [/* ICodec | { type, config } */];
    config.pagination = { currentPageParam: 'page', limitParam: 'per-page' };
    config.auth = { refreshUrl: '/auth/refresh' };
}));
```

| Element | Note |
|---|---|
| defaults | `transports: Transport.Http`, csrf enabled (`src/configure.ts:52-59`) |
| `register()` | sets the container, runs the callback, registers the two transports and `RequestCodec` (`src/index.ts:64-87`) |
| `config.codecs` with `{ type, config }` | needs the container: built at the first request, else `Error('No container to build the codec')` (`src/configure.ts:203-214`) |
| `requestTimeout` | Socket.IO entry only; default `DEFAULT_SOCKETIO_REQUEST_TIMEOUT` = 5000 (`src/configure.ts:161-168`) |
| HTTP base URL | `baseUrl` of the Http entry, else `config.baseUrl`, else `''` (`:149-155`) |

## Build

| Script (`package.json`) | Does |
|---|---|
| `npm run build` | `rimraf ./dist`, `vite build` (library mode, Aurelia plugin; `aurelia`, `@aurelia/*`, `socket.io-client` external), `tsc --emitDeclarationOnly` → `dist/index.es.js`, `dist/types/` |
| `npm test` | Vitest in Chromium (Playwright), against `test/server` |

## Tests

- `test/api.spec.ts`, run in a real Chromium (`vitest.config.mts`, `@vitest/browser-playwright`, `playwright` pinned to
  1.64.0 — the Chromium revision installed): real Fetch, cookies, `sessionStorage`, `crypto.subtle`,
  `socket.io-client`. No mock.
- `test/global-setup.ts` compiles `test/server` (`tsc`, decorator metadata) to `.tmp/test-server`, starts it in its
  own process, provides its origin (`inject('server')`), stops it after the tests.
- `test/server/main.ts`: NestJS 12 + `@blackcube/nestjs-socketio-rest` (installed from the local repository, copied —
  `.npmrc` `install-links=true` — so one `@nestjs/core`), CORS with credentials and exposed pagination and `Vary`.
- On 2026-12-17: 32 passed.
