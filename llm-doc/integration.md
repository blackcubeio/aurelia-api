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
| `npm test` | Vitest in Chromium (Playwright), against `test/server` (NestJS), `test/server-rust`, `test/server-php`; needs `cargo` and `php` |

## Tests

- `test/api.spec.ts`, run in a real Chromium (`vitest.config.mts`, `@vitest/browser-playwright`, `playwright` pinned to
  1.64.0 — the Chromium revision installed): real Fetch, cookies, `sessionStorage`, `crypto.subtle`,
  `socket.io-client`. No mock.
- `test/global-setup.ts` starts three servers, each in its own process, provides their origins (`inject('servers')`),
  stops them after the tests:
  - `test/server/main.ts`, compiled by `tsc` (decorator metadata) to `.tmp/test-server`: NestJS 12 +
    `@blackcube/nestjs-socketio-rest` (installed from the local repository, copied — `.npmrc` `install-links=true` — so
    one `@nestjs/core`);
  - `test/server-rust/src/main.rs`, built by `cargo` to `.tmp/rust-target`: axum 0.8 + `axum-socketio-rest` (the local
    repository, `path = "../../../../rust/axum-socketio-rest"`);
  - `test/server-php/router.php`, under `php -S`: plain PHP, HTTP only, the query and the form bodies read by `$_GET` and
    `$_POST`, its state in `.tmp/php-server-state.json`.

  The same routes on the three, CORS with credentials and exposed pagination and `Vary`.
- The tests run once per server (`describe.each`): the socket tests on NestJS and Rust only, the PHP decoding of a
  form body on PHP only.
- On 2026-12-17: 84 passed (30 NestJS, 30 Rust, 23 PHP, 1 without server), 5 skipped (the tests a server has no
  transport or parser for).
