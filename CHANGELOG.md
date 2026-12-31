# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [2.0.1] - 2026-12-31

- README: what a call becomes on each transport — the URL filled on HTTP, the path template as the channel
  (`get:/items/:id`) and the parameters in the message on Socket.IO.
- `@blackcube/nestjs-socketio-rest`, used by the tests, is required in `^1.0`.

## [2.0.0] - 2026-12-22

- The major version follows the Blackcube 2.0.0 packages. The API does not change.

## [1.0.2] - 2026-12-21

- A refusal read as JSON (`toJson()`, or an error answered in `application/json`) with an empty body, or with a body
  that is not JSON, rejects with its `ApiRefusal` instead of the `SyntaxError` of the parser: a 401 without body is a
  refusal like the others.

## [1.0.1] - 2026-12-18

- `IBleetConfiguration` is renamed `IApiConfiguration`, after `ApiConfiguration`: the configuration at run time
  (`registerGlobalCodec()`, `registerTransportInterface()`).
- The documentation names `BlakConfiguration`, the configuration of `@blackcube/aurelia-kit`.

## [1.0.0] - 2026-12-17

Initial release, published as `@blackcube/aurelia-api`.

- The request builder of `IApiService`: the URL and its path parameters, `queryString`, the body (`fromJson`,
  `fromForm`, `fromMultipart`), the format of the answer, the transports, the cache, the pagination.
- The codecs, run before and after the transport: CSRF, `AuthReconnectCodec` (a token close to its expiry refreshed
  before the request, the new one carried to the socket in `__bearerToken`), `ClearCacheCodec`; the bearer codec and
  the token store are the application's.
- Two transports: HTTP (Fetch, the credentials of the browser) and Socket.io (`<verb>:<path>`, the ack read as an HTTP
  answer), HTTP taken when the socket is not connected.
- The cache of the answers in `sessionStorage`: one entry per value of the headers `Vary` names, `Vary: *` not cached,
  `clearCache()`.
- A refusal (status 400 or more) rejects with `ApiRefusal`, the fields of an RFC 9457 problem read from `errors`.
- The query string and the `fromForm()` body in PHP form (`ids[]=1`, `lines[0][sku]=x`, `filter[status]=open`), the
  values as their text; on the socket, the query as text.
- Documentation: `docs/` for developers, `llm-doc/` for LLMs, shipped in the package.
- Tested in Chromium against NestJS (`@blackcube/nestjs-socketio-rest`) and axum (`axum-socketio-rest`) servers on
  both transports, and a PHP server on HTTP.
- Peer dependencies: `aurelia`, `@aurelia/kernel`, `@aurelia/fetch-client` `^2.0.0-rc.2`, `socket.io-client` `^4.8.1`.
