# aurelia-api — Requests

Files: `src/services/api-service.ts` (`ApiService`, `ApiRequestBuilder`), `src/errors/api-refusal.ts`,
`src/helpers/headers.ts`, `src/enums/pagination.ts`.

## `IApiService`

| Member | Behaviour |
|---|---|
| `url(path, params?)` | a new `ApiRequestBuilder` (`:63-65`) |
| `fetchHtml(url)` | `url(url).toText().get<string>()` (`:71-74`) |
| `encodeHeaders()` | the headers of CSRF + global codecs on an empty POST context (`:235-247`); runs their `encode`, `AuthReconnectCodec` included |
| `refreshToken()` | `POST auth.refreshUrl` on the HTTP transport, outside the codecs, `json`; resolves `body.token`; ≥ 400 → `ApiRefusal`; no URL / no HTTP → `Error` (`:152-176`) |
| `clearCache()` | `ApiService.clearCache()` (`:59-61`, `:39-46`) |
| `execute(builtRequest)` | the pipeline; called by the builder |

## `ApiRequestBuilder`

| Method | Sets |
|---|---|
| `queryString(params)` | merged into `ctx.query` (`:509-512`, `:640-663`); values: `IQueryValue` — text, number, boolean, `Date`, lists, objects; encoded by the transport |
| `fromJson(data?)` | `Content-Type: application/json` (default) |
| `fromForm(data?)` | `Content-Type: application/x-www-form-urlencoded`; HTTP encodes the body in PHP form (`src/helpers/form.ts`) |
| `fromMultipart(formData?)` | `Content-Type: multipart/form-data` (removed by HTTP, the browser sets it) |
| `toJson()` / `toText()` / `toBlob()` / `toXls()` / `toArrayBuffer()` | `Accept` and the format read; default `auto`: `application/json` → json, `text/*` → text, other `application/*` → blob, else text (`src/services/http-service.ts:168-188`) |
| `withInputCodec(c)` / `withOutputCodec(c)` | codecs of this request, after the global ones |
| `withPagination({ currentPage, limit })` | the query parameters named by `config.pagination` (`page`, `per-page`) |
| `withCache({ ttl?, storage? })` | `storage` defaults to `session` (`:605-608`) |
| `withTransport(t)` | this transport only, no fallback |
| `withFallback(ms \| false)` | overrides `config.fallback` |
| `get/post/put/patch/delete<T>()`, `request<T>(verb)` | send; `Promise<IHttpResponse<T>>` |

## Path parameters, query, body

`:name` matches `/:[a-zA-Z_][a-zA-Z0-9_-]*/g` (`src/services/api-service.ts:30`). Value from `params`, else from a body
field; neither → rejected before sending.

| | HTTP (`src/services/http-service.ts:43-95`, `:101-138`) | Socket.IO (`src/services/socketio-service.ts:51-65`, `:97-115`) |
|---|---|---|
| `:name` | `encodeURIComponent` into the URL; a body value is removed from the body | stays in the message; the server extracts it |
| unused params | added to the body unless the body has the field | merged into the message, body wins |
| `ctx.query` | `encodeForm()` in the URL: `a[]=` for a list of values, `a[0][k]=` for a list of objects or lists, `a[k]=`, scalars `String(value)` (`true` → `true`, no conversion), null/undefined/`[]` dropped (`src/helpers/form.ts`) | `formFields()` merged into the message: each value as text; a list or an object reaches NestJS as is, axum-socketio-rest as JSON text — scalars on the socket |
| query written in the URL by the application (`/items?x=1`) | kept | removed from the URL, merged into the message (flat) |
| GET data | joins `ctx.query` in the URL, a data field wins (`src/services/http-service.ts:111-115`) | message |
| body | POST/PUT/PATCH/DELETE: `JSON.stringify`, empty object → no body; `FormData` → multipart | message |
| `fromForm` body | `encodeForm()`: list of values `a[]=`; list holding an object or a list `a[0]=` (with `[]` PHP would split the objects); `a[key]=`, nested; scalars `String(value)`, booleans not converted; `Date` → ISO; `null`/`undefined`/`[]` dropped; values become strings — read back by PHP 8.2 `parse_str` as the sent data (measured, `test/api.spec.ts`) | message, types kept |
| `FormData` | sent | fields only, `File` values dropped |
| URL | `getBaseUrl(Http)` + path | channel `<method lowercase>:<path template>` |

## Answer and refusal

- HTTP: `statusCode`, headers (lowercased by Fetch), body parsed per format; a non-ok answer with `application/json` or `+json` is parsed as JSON whatever the format; a non-ok answer read as JSON with an empty body gives `null`, with a body that is not JSON its text, and still rejects with its `ApiRefusal` (`src/services/http-service.ts:146-175`, `:199-212`).
- Socket.IO: the ack `{ statusCode, headers, body }` as is; the format is not applied.
- Status ≥ 400 → `ApiRefusal.convertResponse(response)`: `statusCode`, `retryAfter` (`Retry-After`, else 0), `errors` when the body has `errors` (`src/errors/api-refusal.ts:23-27`).
- `names(pointer)` / `says(detail)`: true only for a 422 with a matching error (`:69-82`).
- `extractBody(response, expected)`, `extractText(response, expected)` (re-parses a JSON text to keep `errors`), `noContent(response)`: throw the refusal for another status (`:32-64`).
- Transport failure: `Error` (`No transport available`, `Socket unavailable`, `WS request timeout (<channel>)`, `No answer within <n> ms`).

## Pagination

Read when `X-Pagination-Total-Count` is present, case-insensitive (`extractHeader`), on both transports
(`src/services/api-service.ts:278-293`):

| Field | Header | Missing |
|---|---|---|
| `totalCount` | `X-Pagination-Total-Count` | no `pagination` |
| `limit` | `X-Pagination-Limit` | `body.length` when the body is an array, else 0 |
| `currentPage` | `X-Pagination-Current-Page` | `PaginationDefault.CurrentPage` = 1 |
| `totalPages` | `X-Pagination-Total-Pages` | `PaginationDefault.TotalPages` = 1 |

## Cache (`src/services/api-service.ts:311-480`)

| Step | Behaviour |
|---|---|
| base | `hashOf([method, ctx.url, JSON.stringify(query ?? {}), JSON.stringify(data ?? {}), page ?? 0, responseType])`, SHA-256 hex of the parts joined by `\|`, UTF-8 (`:311-342`) |
| no `crypto.subtle` | base `null`: not read, not stored |
| Vary registry | `api-cache-vary:<base>` → `{ names, expires }` in the same storage (`:368-411`) |
| key | no names → `api-cache:<base>`; else `api-cache:` + SHA-256 of base and `name:value` for each name, sorted, value from `ctx.headers` after the input codecs, absent → `''` (`:350-363`) |
| read | after the input codecs; a hit returns the stored answer (already decoded) without transport nor codecs |
| store | status < 400 only; names from the `Vary` of the answer, lowercased, sorted; `*` → nothing stored; no names → registry removed (`:445-463`) |
| expiry | `ttl` seconds → `expires`; no `ttl` → never expires |
| storage | `session` → `sessionStorage` (JSON); `memory` → static `Map`s shared by every `ApiService` of the page |
| clear | `ApiService.clearCache()`: both `Map`s, every `sessionStorage` key starting with `api-cache` (`:39-46`) |

Measured (`test/api.spec.ts`): two pages of a list, `€` in the data, two accounts (`Vary: Authorization`), two languages
at once, `Vary: *`, two queries of one URL, `toText()`/`toJson()` on one URL, a `Vary` in another order, `clearCache()` and `ClearCacheCodec`
on a success and on a refusal.
