# Requests

## Build and send

```typescript
import { resolve } from 'aurelia';
import { IApiService } from '@blackcube/aurelia-api';

export class ItemService {
    public constructor(
        private readonly api: IApiService = resolve(IApiService),
    ) {
    }

    public getItem(id: string): Promise<Item> {
        return this.api.url('/items/:id', { id }).get<Item>()
            .then((response) => {
                return response.body;
            });
    }
}
```

```typescript
api.url('/items/:id', { id: 'a' })        // the path, its :name placeholders and their values
    .queryString({ search: 'foo' })       // lists and objects in PHP form; null and undefined left out

    // body
    .fromJson(data)                       // application/json (default)
    .fromForm(data)                       // application/x-www-form-urlencoded, as PHP writes it
    .fromMultipart(formData)              // multipart/form-data

    // format of the answer
    .toJson()                             // Accept: application/json
    .toText()
    .toBlob()
    .toXls()
    .toArrayBuffer()

    // codecs of this request only — see codecs.md
    .withInputCodec(codec)
    .withOutputCodec(codec)

    // options
    .withPagination({ currentPage: 2, limit: 20 })
    .withCache({ ttl: 300, storage: 'session' })
    .withTransport(Transport.Http)        // this transport only
    .withFallback(5000)                   // or false: overrides config.fallback

    // send
    .get<T>()  .post<T>()  .put<T>()  .patch<T>()  .delete<T>()  .request<T>(verb)
```

Every send returns `Promise<IHttpResponse<T>>`:

```typescript
interface IHttpResponse<T = unknown> {
    statusCode: number;
    headers: Record<string, string>;
    body: T;
    pagination?: IPagination;
}
```

Without a format asked, the answer is read by its `Content-Type`: JSON for `application/json`, text for `text/*`, a
`Blob` for another `application/*`, text otherwise.

## Path parameters, query and body

A `:name` of the path takes its value from the parameters given to `url()`, else from a field of the body. Found in
neither, the request is rejected (`Error: Missing path param ':name'`) before anything is sent.

| | HTTP | Socket.IO |
|---|---|---|
| `:name` | replaced in the URL, URI-encoded; a value taken from the body leaves the body | the parameters and the body travel in the message; the server takes `:name` out |
| a parameter the path does not use | joins the body; a field of the body with the same name wins | joins the message; the field of the body wins |
| the query string | in the URL, in PHP form: `ids[]=1&ids[]=2`, `lines[0][sku]=x` for a list of objects, `filter[status]=open`; a value as its text (`true` stays `true`: a PHP application that wants `1` passes `1`); `null`, `undefined` and an empty list left out | joins the message as a server reads it from a query string — text, lists, objects —: the server reads it as the query of a GET, the body of the other verbs |
| the data of a GET | in the query string, the same way; a field of the data wins over a parameter of the same name | in the message |
| a body of `fromForm()` | encoded as PHP applications read it: `tags[]=a` for a list of values, the indexes for a list of objects (`lines[0][sku]=x`), `address[city]=Lyon`, a value as its text (`true` stays `true`), a date its ISO string; `null`, `undefined` and an empty list left out; every value arrives as text | the object as is, its values keep their type |
| a `FormData` | sent as multipart, files included | its fields only: a socket does not carry files |

The bytes of a file, up or down, go over HTTP: bind the request with `withTransport(Transport.Http)`.

## Errors

A status of 400 or more REJECTS the promise with an `ApiRefusal`, whatever its body: a refusal without body (a 401
often has none) or with a body that is not JSON (the HTML page of a proxy) rejects with its `ApiRefusal` too, even
after `toJson()`. A failure of the transport (network, a socket that does not answer within its `requestTimeout`) or a
request that cannot be built rejects with a plain `Error`.

```typescript
class ApiRefusal extends Error {
    readonly statusCode: number;
    readonly retryAfter: number;            // Retry-After, seconds; 0 when absent
    readonly errors: IProblemError[];       // the errors of a problem (RFC 9457): { pointer: '#/email', detail: '…' }

    names(pointer: string): boolean         // a 422 naming this field
    says(detail: string): boolean           // a 422 saying this of a field

    static convertResponse(response: IHttpResponse): ApiRefusal
    static extractBody<T>(response: IHttpResponse<T>, expected: number): T              // any other status: thrown
    static extractText(response: IHttpResponse<string>, expected: number): string
    static noContent(response: IHttpResponse<string>): void                             // a 204 expected
}
```

```typescript
this.api.url('/users').fromJson({ email }).post<User>()
    .catch((error: unknown) => {
        if (error instanceof ApiRefusal && error.names('#/email') === true) {
            this.emailError = 'form.email.taken';
        }
    });
```

An error answered in JSON — `application/json` or a `+json` type such as `application/problem+json` — is read as JSON
even when `toText()` or `toBlob()` was asked, so its `errors` are kept.

## Pagination

`withPagination({ currentPage, limit })` adds the page asked to the query string (`?page=2&per-page=20`, names from
`config.pagination`; a value left out is not sent). The pagination of the answer is read from its headers — Yii3's,
whatever their case, on both transports:

| Header | `response.pagination` | When absent |
|---|---|---|
| `X-Pagination-Total-Count` | `totalCount` | no `pagination` at all |
| `X-Pagination-Limit` | `limit` | the length of the body when it is a list, else 0 |
| `X-Pagination-Current-Page` | `currentPage` | 1 |
| `X-Pagination-Total-Pages` | `totalPages` | 1 |

A server on another origin must expose these headers in its CORS, or the browser hides them.

## Cache

```typescript
api.url('/products').withCache({ ttl: 60 }).get<Product[]>();                    // sessionStorage, 60 s
api.url('/products').withCache({ ttl: 60, storage: 'memory' }).get<Product[]>(); // the memory of the page
```

| | |
|---|---|
| What is cached | the successes (status < 400), as the output codecs left them; a cached answer does not go through the codecs again |
| `ttl` | seconds; without it, the answer stays until the cache is emptied (or the tab is closed, for `session`) |
| `storage` | `session` (default) or `memory` |
| The key | `api-cache:` + SHA-256 of the method, the URL, the query, the data, the page and the format asked |
| `Vary` of the answer | the values, in the request, of the headers it names join the key — one entry per user, per language |
| `Vary: *` | the answer is not cached |
| Not cached at all | outside a secure context (HTTP on another host than `localhost`): the request is sent, nothing is read or kept |

**The Vary is the application's.** The package never adds one: an answer that depends on the user or the language
must carry `Vary: Authorization` or `Vary: Accept-Language` from the server, or two users share its entry. The values
compared are those the codecs put on the request. A session held by a cookie cannot be compared (the cookie is not a
header of the request the codecs see): empty the cache at the logout.

```typescript
api.clearCache();                                                      // memory and sessionStorage api-cache* keys
api.url('/auth/logout').withOutputCodec(ClearCacheCodec.codec).post(); // the same, when the logout answers
```

## Transport and fallback of one request

`withTransport(Transport.Http)` sends a request on that transport only, without fallback — a refresh carried by an
HttpOnly cookie, the bytes of a file. `withFallback(delay)` gives each transport `delay` ms before the next one replays
the request, `withFallback(false)` disables it; see [transports.md](transports.md).

## Outside the builder

| | |
|---|---|
| `api.fetchHtml(url)` | `api.url(url).toText().get<string>()`: the HTML of a fragment |
| `api.encodeHeaders()` | the headers the CSRF codec and the global codecs put on a request: for a request the API layer does not make (an upload library), so it carries the same `Authorization`, CSRF… |
| `api.refreshToken()` | a fresh access token from `config.auth.refreshUrl` — see [codecs.md](codecs.md) |
| `api.clearCache()` | empties the cache |
