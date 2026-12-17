# Codecs

A codec transforms a request on its way out (`encode`) and/or its answer on its way back (`decode`). Everything a
request needs that is not its own business — a token, a CSRF header, the refresh of a token, the end of a session,
the cleaning of the cache, a common decoding — is a codec, written once and registered once. The pages make plain
requests.

```typescript
interface ICodec<TIn extends object = object, TOut = unknown> {
    encode?: (ctx: IHttpRequest<TIn>) => Promise<IHttpRequest<TIn>>;
    decode?: (ctx: IHttpResponse<TOut>) => Promise<IHttpResponse<TOut>>;
}

interface IHttpRequest<T extends object = object> {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: T;
    pathParams?: IPathParams;
    query?: IQueryParams;                    // the query string, an object until the transport writes it
    socketExtra?: Record<string, unknown>;   // fields merged into the socket message only
}
```

A codec that adds a query parameter adds it to `query`, not to `url`: HTTP writes it in the URL, the socket carries it
in its message.

A codec returns a new context (spread it, do not mutate it). A rejected `encode` stops the request: it is rejected
with that error and nothing is sent.

## The chain

```
  out   1. CSRF                       when csrf.enabled — <meta name="csrf"> → X-CSRF-Token
        2. config.codecs              in their order
        3. registered global codecs   RequestCodec (registered by ApiConfiguration), then registerGlobalCodec()
        4. withInputCodec()           of this request
        ── cache lookup, transport ──
  back  1. pagination                 X-Pagination-* → response.pagination
        2. config.codecs, registered global codecs   (decode)
        3. withOutputCodec()          of this request
        4. status ≥ 400 → rejected with its ApiRefusal; a success is cached
```

The output codecs see the refusals too, before the promise is rejected: a codec can act on a 401.

The headers the codecs put travel on HTTP. On Socket.IO the message carries the data and `socketExtra`, not the
headers: the server reads the token of the socket (its handshake), the headers stay on the client (the cache still
reads them for `Vary`).

## The codecs of the package

| Codec | Does | Where |
|---|---|---|
| `RequestCodec.codec` | `X-Requested-With: XMLHttpRequest` | registered by `ApiConfiguration`: nothing to do |
| `CsrfCodec.fromConfig(config.csrf)` | the CSRF token of `<meta name="…">` in the configured header | run first on every request when `csrf.enabled`: nothing to do |
| `CsrfCodec.codec` | the same with the defaults (`csrf`, `X-CSRF-Token`) | on a request, when the configuration disables it |
| `AjaxifyCodec.codec` | `X-Requested-For: Ajaxify` | on the requests of an Ajaxify fragment |
| `AuthReconnectCodec` | refreshes an access token close to its expiry, before the request; keeps a long-lived socket authenticated without reconnecting | `config.codecs`, after the codec that puts the bearer |
| `ClearCacheCodec.codec` | empties the cache when the answer arrives, success or refusal | on the logout request |

The package has no codec that puts the bearer token: where the token is kept is the application's business. Write it
— see below.

## Writing a codec

A codec without services is an object:

```typescript
const languageCodec: ICodec = {
    encode: (ctx: IHttpRequest): Promise<IHttpRequest> => {
        return Promise.resolve({ ...ctx, headers: { ...ctx.headers, 'Accept-Language': i18n.getLocale() } });
    },
};

config.codecs = [languageCodec];                                  // every request
api.url('/items').withInputCodec(languageCodec).get();            // one request
resolve(IBleetConfiguration).registerGlobalCodec(languageCodec);  // every request, registered at run time
```

A codec that needs services is a class, given to `config.codecs` with its configuration: the container builds it once,
at the first request, with the configuration as first argument; the container is active while it builds, so the
constructor resolves its services by `resolve()`.

```typescript
export class AuthCodec implements ICodec {
    public constructor(
        private readonly config: { storageKey: string },
        private readonly storage: IStorageService = resolve(IStorageService),
    ) {
    }

    public encode = (ctx: IHttpRequest): Promise<IHttpRequest> => {
        return Promise.resolve({
            ...ctx,
            headers: { ...ctx.headers, Authorization: `Bearer ${this.storage.load(this.config.storageKey)}` },
        });
    };
}

config.codecs = [{ type: AuthCodec, config: { storageKey: 'app:access' } }];
```

## The authentication, done by codecs

The whole session of an application — the bearer on every request, the refresh before expiry on HTTP and on a
long-lived socket, the end of the session — without a line in the pages. The server is
`@blackcube/nestjs-socketio-rest` or `axum-socketio-rest` (see [protocol.md](protocol.md)).

**1. The session of the application** keeps the access token; the refresh token stays in its HttpOnly cookie.

```typescript
export interface ISessionService extends SessionService {}
export const ISessionService = DI.createInterface<ISessionService>('ISessionService', (x) => x.singleton(SessionService));

export class SessionService {
    public token: string | null = null;

    public constructor(
        private readonly api: IApiService = resolve(IApiService),
        private readonly sockets: ISocketioManagerService = resolve(ISocketioManagerService),
    ) {
    }

    /** A fresh access token from the refresh cookie (config.auth.refreshUrl), kept. */
    public refresh(): Promise<string> {
        return this.api.refreshToken()
            .then((token) => {
                this.token = token;
                return token;
            });
    }

    /** The end of the session: no token, no socket, no cached answer. */
    public end(): void {
        this.token = null;
        this.sockets.disconnect();
        this.api.clearCache();
    }
}
```

**2. The codecs**, in `main.ts`:

```typescript
const au = new Aurelia();
const session = (): ISessionService => au.container.get(ISessionService);

/** The bearer on every request. */
const authCodec: ICodec = {
    encode: (ctx: IHttpRequest): Promise<IHttpRequest> => {
        const token = session().token;
        return Promise.resolve(token === null ? ctx : { ...ctx, headers: { ...ctx.headers, Authorization: `Bearer ${token}` } });
    },
};

au.register(
    ApiConfiguration.customize((config) => {
        config.auth = { refreshUrl: '/auth/refresh' };
        config.transports = [
            {
                type: Transport.Socketio,
                baseUrl: 'https://api.example.com',
                socketOptions: { auth: (cb) => cb({ token: session().token }) },   // at each handshake
            },
            { type: Transport.Http, baseUrl: 'https://api.example.com/api' },
        ];
        config.codecs = [
            authCodec,
            {
                type: AuthReconnectCodec,                                         // AFTER the bearer codec
                config: {
                    refresh: () => session().refresh(),
                    logout: () => session().end(),
                },
            },
            { type: AuthLogoutCodec, config: { loginRoute: 'login' } },
        ];
    }),
);
```

**3. The end of a session refused by the server** — a codec of the application, on the way back:

```typescript
export class AuthLogoutCodec implements ICodec {
    public constructor(
        private readonly config: { loginRoute: string },
        private readonly session: ISessionService = resolve(ISessionService),
        private readonly router: IRouter = resolve(IRouter),
    ) {
    }

    public decode = (response: IHttpResponse): Promise<IHttpResponse> => {
        if (response.statusCode === HttpStatus.Unauthorized && this.session.token !== null) {
            this.session.end();
            void this.router.load(this.config.loginRoute);
        }
        return Promise.resolve(response);
    };
}
```

**4. The logout** asked by the user:

```typescript
this.api.url('/auth/logout').withOutputCodec(ClearCacheCodec.codec).post()
    .finally(() => {
        this.session.end();
    });
```

### `AuthReconnectCodec`

| | |
|---|---|
| Reads | the `Authorization: Bearer` the codecs before it put on the request (either case), and the `exp` of that JWT — not its signature, the server checks it |
| Does nothing | when there is no bearer, the token is not a JWT with `exp`, or it expires later than `margin` |
| Refreshes | when the token expires within `margin` (60 000 ms by default): calls `refresh` — by default `api.refreshToken()` |
| Then | the fresh token on the `Authorization` of this request, and in `socketExtra.__bearerToken`: the server adopts it for the socket, which stops presenting the expired one — no reconnection |
| On a failed refresh | calls `logout` when given, and rejects the request with the error of the refresh |
| Does not | replay a request answered 401, share one refresh between requests sent at the same time (each one refreshes), keep the fresh token: give a `refresh` that keeps it |

`refresh` must not go through `api.url()`: the request would pass the global codecs again and refresh its own
refresh. `api.refreshToken()` posts on the HTTP transport outside the codecs, with the cookie (`credentials:
'include'`), and resolves with `body.token`; it rejects with an `ApiRefusal` when the server refuses (401
`no_refresh`, `invalid_refresh`), with an `Error` when `auth.refreshUrl` or the HTTP transport is missing.

## Not in the pages

| Written in a page | Belongs in |
|---|---|
| `headers: { Authorization: … }` | the bearer codec, in `config.codecs` |
| a `catch` that logs out on 401 | a global codec reading the status (`AuthLogoutCodec` above) |
| a timer or a check that refreshes the token | `AuthReconnectCodec` |
| a reconnection of the socket after a refresh | `AuthReconnectCodec` (`__bearerToken`) and `auth` as a function |
| emptying `sessionStorage` at the logout | `ClearCacheCodec.codec` or `api.clearCache()` |
| the CSRF token read from the page | nothing: the CSRF codec runs on every request |
| the same transformation of several answers | a codec on those requests, or a global one |
