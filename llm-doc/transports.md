# aurelia-api — Transports

Files: `src/services/http-service.ts`, `src/services/socketio-service.ts`, `src/services/socketio-manager-service.ts`,
`src/services/api-service.ts:183-228` (selection, fallback), `src/configure.ts:143-237`.

## Selection

| | Behaviour | Ref |
|---|---|---|
| candidates | `config.transports` in order, registered (`registerTransportInterface`), `isAvailable()`, filtered by `withTransport` | `src/services/api-service.ts:189-191` |
| none | reject `No transport available` | |
| `fallback` null | the first candidate only; its failure rejects | |
| `fallback` n ms | a candidate that rejects or does not settle within n → next candidate replays the request (possible double execution) | `:201-206`, `:218-228` |
| `withFallback(false)` | null for this request | `:124` |

## HTTP — `IHttpService`

| | Ref |
|---|---|
| `isAvailable()` always true | `:34-36` |
| fetch defaults `credentials: 'include'` | `:26-31` |
| `ctx.query`, and for a verb without body the data (data wins), → `encodeForm()` in the URL; body for POST/PATCH/PUT/DELETE | `:107`, `:111-115` |
| `FormData` → `Content-Type` removed, sent as is | `:122-124` |
| `Content-Type: application/x-www-form-urlencoded` (`fromForm`) → `encodeForm()`, PHP form (`a[]=`, `a[0][k]=`); other body → `JSON.stringify`; both only when it has keys | `:125-131`, `src/helpers/form.ts` |
| headers copied from the context; Fetch lowercases response headers | `:134`, `:145-148` |

## Socket.IO — `ISocketioService`

| Member | Behaviour | Ref |
|---|---|---|
| `connect(namespace = '/', options?)` | sets the namespace of the transport, delegates to the manager; never rejects | `:84-87` |
| `disconnect()` | the manager's `disconnect(namespace)` | `:89-91` |
| `isConnected()` | socket of the namespace connected | `:30-32` |
| `isAvailable()` | connected or connecting | `:40-42` |
| `prepareRequest` | URL without query; message `{ ...pathParams, ...query written in the URL, ...formFields(ctx.query), ...body, ...socketExtra }`; `FormData` flattened, files dropped | `:51-78` |
| `execute` | channel `` `${method.toLowerCase()}:${url}` ``; waits a connection in flight; failed → `Socket unavailable`; else `manager.request` | `:97-115` |

One namespace per `ISocketioService` (a singleton): the last `connect()` sets it.

## Manager — `ISocketioManagerService`

| Member | Behaviour | Ref |
|---|---|---|
| `connect(ns = '/', options?)` | `Promise<boolean>`; options kept per namespace; `io(baseUrl + ns, { transports: ['websocket'], timeout: 20000, ...options, reconnection: false })`; subscriptions attached before `connect` | `:66-108` |
| `disconnect(ns?)` | one namespace, or all (`null`): no more reconnection | `:110-127` |
| `on(ns, event, cb)` | registered (re-attached on every new socket), attached now if a socket exists, connects when needed | `:145-154` |
| `off(ns, event, cb)` | | `:156-163` |
| `emit(ns, event, payload)` | connects when needed, no ack | `:168-172` |
| `request(ns, event, payload)` | ack, `requestTimeout` of the Socket.IO entry → `WS request timeout (<event>)` | `:178-191` |
| reconnection | any disconnect but `io client disconnect`, and `connect_error`: delay `min(1000 × 1.5^attempts, 30000)`, forever while wanted | `:206-218`, `:256-275` |
| wake-up | `visibilitychange` → visible, `online`: immediate reconnect of wanted namespaces | `:51-56`, `:223-231` |

Options precedence: `connect()` options > options given before for the namespace > `socketOptions` of the Socket.IO
transport entry (`:88`). `auth` as a function is called by socket.io-client at each handshake.
