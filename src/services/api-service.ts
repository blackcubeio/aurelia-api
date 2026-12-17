import {DI, ILogger, IPlatform, resolve} from 'aurelia';
import {
    IBuiltRequest,
    ICacheConfig,
    ICacheEntry,
    ICacheVary,
    ICodec,
    IHttpRequest,
    IHttpResponse,
    IPaginationConfig,
    IPathParams,
    IQueryParams,
    ITransport
} from '../interfaces/api';
import {IBleetConfiguration} from '../configure';
import {CsrfCodec} from '../codecs/csrf-codec';
import {Transport} from '../enums/api';
import {HttpStatus, ResponseHeader} from '../enums/http';
import {PaginationDefault, PaginationHeader} from '../enums/pagination';
import {ApiRefusal} from '../errors/api-refusal';
import {extractHeader} from '../helpers/headers';

export interface IApiService extends ApiService {}
export const IApiService = /*@__PURE__*/DI.createInterface<IApiService>(
    'IApiService',
    (x) => x.singleton(ApiService)
);

export class ApiService {
    private static readonly PARAM_PATTERN = /:[a-zA-Z_][a-zA-Z0-9_-]*/g;
    /** The cache in memory: the page's, as sessionStorage is the tab's — one for the page, whatever the container. */
    private static readonly memoryCache = new Map<string, ICacheEntry>();
    private static readonly memoryVary = new Map<string, ICacheVary>();

    /**
     * Empties the cache — the memory one and the keys of the cache in sessionStorage (`api-cache…`), nothing else of
     * it: what a logout does (ClearCacheCodec), so that no answer of a session is served to the next one.
     */
    public static clearCache(): void {
        ApiService.memoryCache.clear();
        ApiService.memoryVary.clear();
        const cacheKeys = Object.keys(sessionStorage).filter((key) => key.startsWith('api-cache'));
        for (const key of cacheKeys) {
            sessionStorage.removeItem(key);
        }
    }

    public constructor(
        private readonly logger: ILogger = resolve(ILogger).scopeTo('ApiService'),
        private readonly config: IBleetConfiguration = resolve(IBleetConfiguration),
        private readonly p: IPlatform = resolve(IPlatform),
    ) {
        this.logger.trace('constructor');
    }

    /**
     * Empties the cache (ApiService.clearCache)
     */
    public clearCache(): void {
        ApiService.clearCache();
    }

    public url(path: string, params?: IPathParams): ApiRequestBuilder {
        return new ApiRequestBuilder(this, path, params);
    }

    /**
     * Simple HTML fetch for AJAX dialogs (modal/drawer)
     * Returns full response for status code checking
     */
    public fetchHtml(url: string): Promise<IHttpResponse<string>> {
        this.logger.trace('fetchHtml', url);
        return this.url(url).toText().get<string>();
    }

    /**
     * An error status rejects with its ApiRefusal (status, Retry-After, the errors of its problem), as a success
     * resolves; only the successes go in the cache. A request that cannot be built (a path parameter found nowhere)
     * rejects too: nothing is thrown, the caller has one place to catch.
     */
    public execute<T>(request: IBuiltRequest): Promise<IHttpResponse<T>> {
        this.logger.trace('execute', request.method, request.url);

        const initialCtx: IHttpRequest = {
            url: request.url,
            method: request.method,
            headers: request.headers,
            data: request.data,
            pathParams: request.pathParams
        };

        const globalCodecs = this.config.getGlobalCodecs();
        const allInputCodecs: ICodec[] = [
            ...this.buildInputCodecs(globalCodecs),
            ...request.inputCodecs,
        ];
        const allOutputCodecs: ICodec[] = [
            ...globalCodecs,
            ...request.outputCodecs,
        ];

        const validated = Promise.resolve().then(() => {
            this.validateParams(request.url, request.pathParams, request.data);
            return initialCtx;
        });
        const ctxPromise = allInputCodecs.reduce(
            (promise, codec) => codec.encode ? promise.then((ctx) => codec.encode!(ctx)) : promise,
            validated
        );

        return ctxPromise.then((ctx) => {
            const cacheBasePromise = request.cache ? this.genCacheBase(request, ctx) : Promise.resolve(null);
            const cacheKeyPromise = cacheBasePromise.then((cacheBase) => {
                return cacheBase === null ? null : this.genCacheKey(cacheBase, this.getVary(request, cacheBase), ctx);
            });
            return Promise.all([cacheBasePromise, cacheKeyPromise]).then(([cacheBase, cacheKey]) => {
                const cached = cacheKey === null ? null : this.getFromCache<T>(request, cacheKey);
                if (cached) {
                    this.logger.trace('execute:cache-hit');
                    return Promise.resolve(cached);
                }

                const fallback = request.fallback === undefined ? this.config.getFallback() : (request.fallback === false ? null : request.fallback);
                return this.executeWithFallback<T>(ctx, request.responseType, request.transport, fallback)
                    .then((response) => {
                        // A codec rewrites the body it receives; the request declared the T the chain ends with
                        return allOutputCodecs.reduce<Promise<IHttpResponse<T>>>(
                            (promise, codec) => codec.decode ? promise.then((r) => codec.decode!(r) as Promise<IHttpResponse<T>>) : promise,
                            Promise.resolve(this.decodePagination(response))
                        );
                    })
                    .then((response) => {
                        let result: Promise<IHttpResponse<T>> = Promise.resolve(response);
                        if (response.statusCode >= HttpStatus.BadRequest) {
                            result = Promise.reject(ApiRefusal.convertResponse(response));
                        } else if (cacheBase !== null) {
                            result = this.storeInCache(request, cacheBase, ctx, response).then(() => response);
                        }
                        return result;
                    });
            });
        });
    }

    /**
     * A fresh access token from the refresh endpoint (`auth.refreshUrl`): a POST on the HTTP transport (its credentials
     * carry the refresh cookie), run OUTSIDE the global codecs — so an AuthReconnectCodec does not refresh its own
     * refresh. The caller keeps it (the storage is the application's, not the api's). Rejects when no refresh URL is
     * configured, no HTTP transport is available, or the endpoint refuses (its ApiRefusal).
     */
    public refreshToken(): Promise<string> {
        const refreshUrl = this.config.getRefreshUrl();
        const http = this.config.getTransport(Transport.Http);
        let result: Promise<string>;

        if (refreshUrl === null) {
            result = Promise.reject(new Error('refreshToken: no auth.refreshUrl configured'));
        } else if (http === null) {
            result = Promise.reject(new Error('refreshToken: no HTTP transport available'));
        } else {
            const ctx: IHttpRequest = {
                url: refreshUrl,
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
            };
            result = http.execute<{ token: string }>(http.prepareRequest(ctx), 'json')
                .then((response) => {
                    return response.statusCode >= HttpStatus.BadRequest
                        ? Promise.reject(ApiRefusal.convertResponse(response))
                        : response.body.token;
                });
        }

        return result;
    }

    /**
     * The first available transport answers (a request bound with withTransport only uses that one). With a
     * fallback delay, a transport that fails or does not answer within it hands the request over to the next one,
     * which replays it; without fallback (null), its failure rejects the request.
     */
    private executeWithFallback<T>(
        ctx: IHttpRequest,
        responseType: 'json' | 'text' | 'blob' | 'arraybuffer' | 'auto',
        only: Transport | null,
        fallback: number | null
    ): Promise<IHttpResponse<T>> {
        const transports = this.config.getAvailableTransports().filter((candidate) => {
            return (only === null || candidate.type === only) && candidate.isAvailable() === true;
        });

        const tryTransport = (index: number, lastError: Error | null): Promise<IHttpResponse<T>> => {
            let attempt: Promise<IHttpResponse<T>>;
            if (index >= transports.length) {
                attempt = Promise.reject(lastError ?? new Error('No transport available'));
            } else {
                const transport: ITransport = transports[index];
                this.logger.trace('execute:trying', transport.type);
                attempt = transport.execute<T>(transport.prepareRequest(ctx), responseType);
                if (fallback !== null && index < transports.length - 1) {
                    attempt = this.withinDelay(attempt, fallback)
                        .catch((error: Error) => {
                            this.logger.warn('execute:fallback', transport.type, error);
                            return tryTransport(index + 1, error);
                        });
                }
            }
            return attempt;
        };

        return tryTransport(0, null);
    }

    /**
     * The attempt, rejected when it has not settled within delay ms
     */
    private withinDelay<T>(attempt: Promise<T>, delay: number): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const timer = this.p.setTimeout(() => {
                reject(new Error(`No answer within ${delay} ms`));
            }, delay);
            attempt
                .then(resolve, reject)
                .finally(() => {
                    this.p.clearTimeout(timer);
                });
        });
    }

    /**
     * The headers the input codecs of every request (CSRF, global codecs) put on a request: for a request that does
     * not go through the ApiService (an upload by Resumable.js), so that it carries the same headers (Authorization…)
     */
    public encodeHeaders(): Promise<Record<string, string>> {
        const initialCtx: IHttpRequest = {
            url: '',
            method: 'POST',
            headers: {},
        };
        return this.buildInputCodecs(this.config.getGlobalCodecs())
            .reduce((promise, codec) => {
                return codec.encode ? promise.then((ctx) => { return codec.encode!(ctx); }) : promise;
            }, Promise.resolve(initialCtx))
            .then((ctx) => {
                return ctx.headers;
            });
    }

    /**
     * The query parameters of the page asked, under the names of the configuration (pagination)
     */
    public convertPagination(pagination: IPaginationConfig): IQueryParams {
        const params = this.config.getPaginationParams();
        return {
            [params.currentPageParam]: pagination.currentPage,
            [params.limitParam]: pagination.limit,
        };
    }

    /**
     * The input codecs of every request: the CSRF codec when it is enabled, then the global codecs
     */
    private buildInputCodecs(globalCodecs: ICodec[]): ICodec[] {
        const csrfConfig = this.config.getCsrfConfig();
        const codecs: ICodec[] = [];
        if (csrfConfig.enabled) {
            codecs.push(CsrfCodec.fromConfig(csrfConfig));
        }
        codecs.push(...globalCodecs);
        return codecs;
    }

    /**
     * The pagination of a list read from its headers (PaginationHeader, whatever their case: the socket keeps the
     * server's), the same on both transports; a response without X-Pagination-Total-Count is left as it is
     */
    private decodePagination<T>(response: IHttpResponse<T>): IHttpResponse<T> {
        const totalCount = extractHeader(response.headers, PaginationHeader.TotalCount);
        let decoded = response;
        if (totalCount !== undefined) {
            decoded = {
                ...response,
                pagination: {
                    limit: Number(extractHeader(response.headers, PaginationHeader.Limit) ?? (Array.isArray(response.body) ? response.body.length : 0)),
                    currentPage: Number(extractHeader(response.headers, PaginationHeader.CurrentPage) ?? PaginationDefault.CurrentPage),
                    totalPages: Number(extractHeader(response.headers, PaginationHeader.TotalPages) ?? PaginationDefault.TotalPages),
                    totalCount: Number(totalCount),
                },
            };
        }
        return decoded;
    }

    private validateParams(url: string, pathParams?: IPathParams, data?: object): void {
        const matches = url.match(ApiService.PARAM_PATTERN) ?? [];
        for (const match of matches) {
            const paramName = match.slice(1);
            const inPathParams = pathParams !== undefined && paramName in pathParams;
            const inData = typeof data === 'object' && data !== null && paramName in data;
            if (!inPathParams && !inData) {
                throw new Error(`Missing path param '${match}'`);
            }
        }
    }

    /**
     * The SHA-256 (hex) of these parts — every character taken (UTF-8). null when the page is not a secure context (HTTP
     * on another host than localhost: no crypto.subtle).
     */
    private hashOf(parts: Array<string | number>): Promise<string | null> {
        const subtle = this.p.globalThis.crypto?.subtle;
        let hash: Promise<string | null> = Promise.resolve(null);

        if (subtle !== undefined) {
            hash = subtle.digest('SHA-256', new TextEncoder().encode(parts.join('|')))
                .then((digest) => {
                    const hex = Array.from(new Uint8Array(digest), (byte) => {
                        return byte.toString(16).padStart(2, '0');
                    });
                    return hex.join('');
                });
        }

        return hash;
    }

    /**
     * The base of a request in the cache: the SHA-256 of its method, its URL (query string included), its data, its
     * page and the type of answer it reads — no two requests on one base. null outside a secure context: the request
     * is then neither read from nor put in the cache.
     */
    private genCacheBase(request: IBuiltRequest, ctx: IHttpRequest): Promise<string | null> {
        return this.hashOf([
            request.method,
            ctx.url,
            JSON.stringify(ctx.data ?? {}),
            request.pagination?.currentPage ?? 0,
            request.responseType,
        ]);
    }

    /**
     * The key of the variant of a request: `api-cache:<base>` when its answers vary on nothing; else `api-cache:` and
     * the SHA-256 of the base and of the value, in this request, of each header its Vary names (an absent one is
     * empty), the names sorted: the order of the Vary does not matter. The Vary is the application's: the API layer
     * reads it, it never adds one.
     */
    private genCacheKey(base: string, vary: string[], ctx: IHttpRequest): Promise<string> {
        let key: Promise<string> = Promise.resolve('api-cache:' + base);

        if (vary.length > 0) {
            const values = [...vary].sort().map((name) => {
                return name + ':' + (extractHeader(ctx.headers, name) ?? '');
            });
            key = this.hashOf([base, ...values]).then((hash) => {
                return 'api-cache:' + (hash ?? base);
            });
        }

        return key;
    }

    /**
     * The Vary kept for the answers of a request (`api-cache-vary:<base>`), none when there is none or it expired
     */
    private getVary(request: IBuiltRequest, base: string): string[] {
        const key = 'api-cache-vary:' + base;
        const storage = request.cache?.storage ?? 'session';
        let vary: ICacheVary | null = null;
        let names: string[] = [];

        if (storage === 'session') {
            const raw = sessionStorage.getItem(key);
            vary = raw ? JSON.parse(raw) : null;
        } else {
            vary = ApiService.memoryVary.get(key) ?? null;
        }

        if (vary !== null && (vary.expires === null || Date.now() <= vary.expires)) {
            names = vary.names;
        }

        return names;
    }

    /**
     * Keeps the Vary of an answer beside it, for as long; an answer that varies on nothing leaves no Vary
     */
    private storeVary(request: IBuiltRequest, base: string, names: string[]): void {
        const key = 'api-cache-vary:' + base;
        const storage = request.cache?.storage ?? 'session';
        const ttl = request.cache?.ttl;
        const vary: ICacheVary = {
            names,
            expires: ttl ? Date.now() + (ttl * 1000) : null,
        };

        if (names.length === 0) {
            if (storage === 'session') {
                sessionStorage.removeItem(key);
            } else {
                ApiService.memoryVary.delete(key);
            }
        } else if (storage === 'session') {
            sessionStorage.setItem(key, JSON.stringify(vary));
        } else {
            ApiService.memoryVary.set(key, vary);
        }
    }

    private getFromCache<T>(request: IBuiltRequest, key: string): IHttpResponse<T> | null {
        const storage = request.cache?.storage ?? 'session';

        let entry: ICacheEntry | null = null;

        if (storage === 'session') {
            const raw = sessionStorage.getItem(key);
            entry = raw ? JSON.parse(raw) : null;
        } else {
            entry = ApiService.memoryCache.get(key) ?? null;
        }

        if (!entry) {
            return null;
        }

        if (entry.expires && Date.now() > entry.expires) {
            if (storage === 'session') {
                sessionStorage.removeItem(key);
            } else {
                ApiService.memoryCache.delete(key);
            }
            return null;
        }

        return entry.data as IHttpResponse<T>;
    }

    /**
     * Puts a success in the cache under the key of its variant, its Vary kept beside it; an answer whose Vary is `*`
     * varies on anything: it is not cached
     */
    private storeInCache(request: IBuiltRequest, base: string, ctx: IHttpRequest, response: IHttpResponse): Promise<void> {
        const names = (extractHeader(response.headers, ResponseHeader.Vary) ?? '')
            .split(',')
            .map((name) => {
                return name.trim().toLowerCase();
            })
            .filter((name) => name !== '')
            .sort();
        let stored: Promise<void> = Promise.resolve();

        if (names.includes('*') === false) {
            this.storeVary(request, base, names);
            stored = this.genCacheKey(base, names, ctx).then((key) => {
                this.storeEntry(request, key, response);
            });
        }

        return stored;
    }

    private storeEntry(request: IBuiltRequest, key: string, response: IHttpResponse): void {
        const storage = request.cache?.storage ?? 'session';
        const ttl = request.cache?.ttl;

        const entry: ICacheEntry = {
            data: response,
            expires: ttl ? Date.now() + (ttl * 1000) : null,
            created: Date.now()
        };

        if (storage === 'session') {
            sessionStorage.setItem(key, JSON.stringify(entry));
        } else {
            ApiService.memoryCache.set(key, entry);
        }
    }
}

export class ApiRequestBuilder {
    private _url: string;
    private _method: string = 'GET';
    private _data: object | undefined;
    private _pathParams: IPathParams | undefined;
    private _queryString: IQueryParams = {};
    private _headers: Record<string, string> = {};
    private _inputCodecs: ICodec[] = [];
    private _outputCodecs: ICodec[] = [];
    private _pagination: IPaginationConfig | null = null;
    private _cache: ICacheConfig | null = null;
    private _contentType: string = 'application/json';
    private _accept: string = 'application/json';
    private _responseType: 'json' | 'text' | 'blob' | 'arraybuffer' | 'auto' = 'auto';
    private _transport: Transport | null = null;
    private _fallback: number | false | undefined = undefined;

    constructor(
        private api: ApiService,
        path: string,
        pathParams?: IPathParams
    ) {
        this._url = path;
        this._pathParams = pathParams;
    }

    public queryString(params: IQueryParams): this {
        this._queryString = {...this._queryString, ...params};
        return this;
    }

    public fromJson<T extends object>(data?: T): this {
        this._contentType = 'application/json';
        if (data !== undefined) {
            this._data = data;
        }
        return this;
    }

    public fromForm<T extends object>(data?: T): this {
        this._contentType = 'application/x-www-form-urlencoded';
        if (data !== undefined) {
            this._data = data;
        }
        return this;
    }

    public fromMultipart(data?: FormData): this {
        this._contentType = 'multipart/form-data';
        if (data !== undefined) {
            this._data = data;
        }
        return this;
    }

    public toJson(): this {
        this._accept = 'application/json';
        this._responseType = 'json';
        return this;
    }

    public toXls(): this {
        this._accept = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
        this._responseType = 'blob';
        return this;
    }

    public toBlob(): this {
        this._accept = 'application/octet-stream';
        this._responseType = 'blob';
        return this;
    }

    public toText(): this {
        this._accept = 'text/plain';
        this._responseType = 'text';
        return this;
    }

    public toArrayBuffer(): this {
        this._accept = 'application/octet-stream';
        this._responseType = 'arraybuffer';
        return this;
    }

    public withInputCodec(codec: ICodec): this {
        this._inputCodecs.push(codec);
        return this;
    }

    public withOutputCodec(codec: ICodec): this {
        this._outputCodecs.push(codec);
        return this;
    }

    /**
     * The page asked: its parameters join the query string, under the names of the configuration (pagination); the
     * pagination of the response is read from its headers (IHttpResponse.pagination)
     */
    public withPagination(config?: IPaginationConfig): this {
        this._pagination = {...config};
        return this;
    }

    /**
     * Binds the request to one transport, without falling back to the others: a refresh of an HttpOnly cookie, the
     * bytes of a file (the socket does not carry them).
     */
    public withTransport(transport: Transport): this {
        this._transport = transport;
        return this;
    }

    /**
     * Fallback of this request: a delay (ms) given to each transport before the next one replays it, or false for
     * no fallback; without it, the fallback of the configuration.
     */
    public withFallback(fallback: number | false): this {
        this._fallback = fallback;
        return this;
    }

    public withCache(config?: ICacheConfig): this {
        this._cache = {storage: 'session', ...config};
        return this;
    }

    public get<T>(): Promise<IHttpResponse<T>> {
        this._method = 'GET';
        return this.api.execute<T>(this.build());
    }

    public post<T>(): Promise<IHttpResponse<T>> {
        this._method = 'POST';
        return this.api.execute<T>(this.build());
    }

    public put<T>(): Promise<IHttpResponse<T>> {
        this._method = 'PUT';
        return this.api.execute<T>(this.build());
    }

    public patch<T>(): Promise<IHttpResponse<T>> {
        this._method = 'PATCH';
        return this.api.execute<T>(this.build());
    }

    public delete<T>(): Promise<IHttpResponse<T>> {
        this._method = 'DELETE';
        return this.api.execute<T>(this.build());
    }

    public request<T>(verb: string): Promise<IHttpResponse<T>> {
        this._method = verb.toUpperCase();
        return this.api.execute<T>(this.build());
    }

    private build(): IBuiltRequest {
        const query: IQueryParams = this._pagination === null
            ? this._queryString
            : {...this._queryString, ...this.api.convertPagination(this._pagination)};
        return {
            url: this.appendQueryString(this._url, query),
            method: this._method,
            headers: {
                'Content-Type': this._contentType,
                'Accept': this._accept,
                ...this._headers
            },
            data: this._data,
            pathParams: this._pathParams,
            responseType: this._responseType,
            transport: this._transport,
            fallback: this._fallback,
            inputCodecs: this._inputCodecs,
            outputCodecs: this._outputCodecs,
            pagination: this._pagination,
            cache: this._cache
        };
    }

    private appendQueryString(url: string, query: IQueryParams): string {
        if (Object.keys(query).length === 0) {
            return url;
        }

        const params = new URLSearchParams();
        for (const [key, value] of Object.entries(query)) {
            if (value !== undefined && value !== null) {
                params.append(key, String(value));
            }
        }

        const qs = params.toString();
        if (!qs) {
            return url;
        }

        return url.includes('?') ? `${url}&${qs}` : `${url}?${qs}`;
    }
}