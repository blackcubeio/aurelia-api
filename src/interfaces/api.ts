import {Transport} from '../enums/api';

export interface ITransport {
    readonly type: Transport;
    isAvailable(): boolean;
    prepareRequest(ctx: IHttpRequest): IHttpRequest;
    execute<T>(ctx: IHttpRequest, responseType?: string): Promise<IHttpResponse<T>>;
}

export interface IHttpResponse<T = unknown> {
    statusCode: number;
    headers: Record<string, string>;
    body: T;
    pagination?: IPagination;
}

/**
 * The pagination of a list, read from its headers (PaginationHeader): one field per header
 */
export interface IPagination {
    limit: number;
    currentPage: number;
    totalPages: number;
    totalCount: number;
}

/**
 * The values of the path parameters (`:id`): interpolated in the URL, or carried in the socket message
 */
export type IPathParams = Record<string, string | number>;

/**
 * A value of a query string: a list or an object is written in PHP form (`ids[]=1`, `filter[status]=open`), any other
 * value as its text (`true` stays `true`); null and undefined are left out
 */
export type IQueryValue = string | number | boolean | Date | null | undefined | IQueryValue[] | { [name: string]: IQueryValue };

/**
 * The values of a query string
 */
export type IQueryParams = Record<string, IQueryValue>;

/**
 * A request: its body is a JSON object, or a FormData (multipart)
 */
export interface IHttpRequest<T extends object = object> {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: T;
    pathParams?: IPathParams;
    /**
     * The query string, kept as an object until the transport: HTTP writes it in the URL in PHP form, the socket
     * merges into its message the fields a server reads from it. A codec reads and changes it here, not in the URL.
     */
    query?: IQueryParams;
    /**
     * Fields merged into the socket message only — the HTTP transport ignores them. For a codec that must carry
     * something through the socket channel without putting it in the body, e.g. a freshly refreshed bearer token a
     * long-lived socket presents so it stops sending an expired one (AuthReconnectCodec, __bearerToken).
     */
    socketExtra?: Record<string, unknown>;
}

export interface ICodec<TIn extends object = object, TOut = unknown> {
    encode?: (ctx: IHttpRequest<TIn>) => Promise<IHttpRequest<TIn>>;
    decode?: (ctx: IHttpResponse<TOut>) => Promise<IHttpResponse<TOut>>;
}

/**
 * A codec built by the container with its configuration: its constructor takes the configuration first, and its
 * services by resolve() (e.g. `{ type: AuthCodec, config: { storageKey: 'app:access' } }`)
 */
export interface CodecWithConfig {
    type: new (config: never) => ICodec;
    config: unknown;
}

export type CodecEntry = ICodec | CodecWithConfig;

/**
 * One invalid field of a request: a JSON Pointer to it (`#/email`) and what is wrong (RFC 9457 §3, the errors
 * extension of its example)
 */
export interface IProblemError {
    pointer: string;
    detail: string;
}

/**
 * An error answered as application/problem+json (RFC 9457 §3.1); a validation error adds errors
 */
export interface IProblem {
    type: string;
    title: string;
    status: number;
    detail: string;
    instance: string;
    errors?: IProblemError[];
}

export interface ICacheConfig {
    ttl?: number;
    storage?: 'memory' | 'session';
}

/**
 * The page a request asks (withPagination): sent in its query string, a value left out is not sent
 */
export interface IPaginationConfig {
    currentPage?: number;
    limit?: number;
}

/**
 * The names of the query parameters of the page asked (the configuration's pagination)
 */
export interface IPaginationParams {
    currentPageParam?: string;
    limitParam?: string;
}

export interface IBuiltRequest {
    url: string;
    method: string;
    headers: Record<string, string>;
    data?: object;
    pathParams?: IPathParams;
    query: IQueryParams;
    responseType: 'json' | 'text' | 'blob' | 'arraybuffer' | 'auto';
    transport: Transport | null;
    fallback: number | false | undefined;
    inputCodecs: ICodec[];
    outputCodecs: ICodec[];
    pagination: IPaginationConfig | null;
    cache: ICacheConfig | null;
}

export interface ICacheEntry {
    data: IHttpResponse;
    expires: number | null;
    created: number;
}

/**
 * The Vary of the answers of a request, kept beside them (`api-cache-vary:<base>`): the request headers, lowercased,
 * whose values tell its variants apart
 */
export interface ICacheVary {
    names: string[];
    expires: number | null;
}
