import {DI, ILogger, resolve} from 'aurelia';
import {HttpClientConfiguration, IHttpClient} from '@aurelia/fetch-client';
import {IHttpRequest, IHttpResponse, ITransport} from '../interfaces/api';
import {Transport} from '../enums/api';
import {IApiConfiguration} from '../configure';
import {encodeForm} from '../helpers/form';

export interface IHttpService extends HttpService {}
export const IHttpService = DI.createInterface<IHttpService>(
    'IHttpService',
    (x) => x.singleton(HttpService)
);

export class HttpService implements ITransport {
    public readonly type = Transport.Http;

    /**
     * The headers come from the codecs (RequestCodec is a global codec); credentials is a fetch option.
     */
    public constructor(
        private readonly logger: ILogger = resolve(ILogger).scopeTo('HttpService'),
        private readonly httpClient: IHttpClient = resolve(IHttpClient),
        private readonly config: IApiConfiguration = resolve(IApiConfiguration),
    ) {
        this.logger.trace('constructor');
        this.httpClient.configure((config: HttpClientConfiguration) => {
            config.withDefaults({
                credentials: 'include'
            });
            return config;
        });
    }

    public isAvailable(): boolean {
        return true;
    }

    /**
     * Fills the :name placeholders of the URL, from the path params first, else from the body (the field then leaves
     * the body). As on the socket, the path params the URL does not use join the body, without replacing a field of
     * the body: the field of the body wins.
     */
    public prepareRequest(ctx: IHttpRequest): IHttpRequest {
        const baseUrl = this.config.getBaseUrl(Transport.Http);
        let url = baseUrl + ctx.url;
        const pathParams = ctx.pathParams ?? {};
        const paramPattern = /:[a-zA-Z_][a-zA-Z0-9_-]*/g;
        const matches = ctx.url.match(paramPattern) ?? [];
        const usedParams: string[] = [];
        let data: FormData | Record<string, unknown>;

        if (ctx.data instanceof FormData) {
            const formData: FormData = ctx.data;
            for (const match of matches) {
                const paramName = match.slice(1);
                if (paramName in pathParams) {
                    url = url.replace(match, encodeURIComponent(String(pathParams[paramName])));
                    usedParams.push(paramName);
                }
            }
            for (const [name, value] of Object.entries(pathParams)) {
                if (usedParams.includes(name) === false && formData.has(name) === false) {
                    formData.append(name, String(value));
                }
            }
            data = formData;
        } else {
            const fields: Record<string, unknown> = {...ctx.data};
            for (const match of matches) {
                const paramName = match.slice(1);
                const fromPathParams = paramName in pathParams;
                const value = fromPathParams ? pathParams[paramName] : fields[paramName];
                url = url.replace(match, encodeURIComponent(String(value)));
                if (fromPathParams === true) {
                    usedParams.push(paramName);
                } else {
                    delete fields[paramName];
                }
            }
            for (const [name, value] of Object.entries(pathParams)) {
                if (usedParams.includes(name) === false && (name in fields) === false) {
                    fields[name] = value;
                }
            }
            data = fields;
        }

        return {
            url,
            method: ctx.method,
            headers: ctx.headers,
            data,
            query: ctx.query
        };
    }

    /**
     * The query string is written in PHP form (encodeForm). Without a body (GET…), the data joins it: the server reads
     * it there as it reads the body; a field of the data wins over a param of the same name, as on the socket.
     */
    public execute<T>(
        ctx: IHttpRequest,
        responseType: 'json' | 'text' | 'blob' | 'arraybuffer' | 'auto' = 'json'
    ): Promise<IHttpResponse<T>> {
        this.logger.trace('execute', ctx.method, ctx.url);

        const hasBody = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(ctx.method.toUpperCase());
        const headers = { ...ctx.headers };
        let url = ctx.url;

        const dataInQuery = hasBody === false && ctx.data !== undefined && (ctx.data instanceof FormData) === false;
        const qs = encodeForm({...ctx.query, ...(dataInQuery === true ? ctx.data : {})}).toString();
        if (qs !== '') {
            url = url.includes('?') ? `${url}&${qs}` : `${url}?${qs}`;
        }

        const init: RequestInit = {
            method: ctx.method.toUpperCase(),
        };

        if (hasBody && ctx.data) {
            if (ctx.data instanceof FormData) {
                delete headers['Content-Type'];
                init.body = ctx.data;
            } else if (Object.keys(ctx.data).length > 0) {
                if (headers['Content-Type'] === 'application/x-www-form-urlencoded') {
                    init.body = encodeForm(ctx.data);
                } else {
                    init.body = JSON.stringify(ctx.data);
                }
            }
        }

        init.headers = headers;

        return this.httpClient.fetch(url, init)
            .then((response) => this.parseResponse<T>(response, responseType));
    }

    /**
     * An error answered in JSON — application/json, or a +json type (RFC 6839 §3.1) such as the problem of RFC 9457,
     * application/problem+json — is read as JSON whatever the expected type (blob, text): its message is kept.
     * An error read as JSON may have no body (a 401 often has none) or a body that is not JSON (the HTML page of a
     * proxy): it is null, or its text, so that the refusal still rejects with its ApiRefusal.
     */
    private parseResponse<T>(response: Response, responseType: string): Promise<IHttpResponse<T>> {
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => {
            headers[key] = value;
        });

        const contentType = (response.headers.get('Content-Type') ?? '').toLowerCase();
        const isJsonError = response.ok === false
            && (contentType.includes('application/json') || contentType.includes('+json'));
        let effectiveType: string = responseType;
        if (isJsonError === true) {
            effectiveType = 'json';
        } else if (responseType === 'auto') {
            effectiveType = this.detectResponseType(response.headers.get('Content-Type'));
        }

        let parsedBody: Promise<T>;
        if (response.ok === false && effectiveType === 'json') {
            parsedBody = this.parseErrorBody<T>(response);
        } else {
            parsedBody = this.parseBody<T>(response, effectiveType);
        }

        return parsedBody
            .then((body) => ({
                statusCode: response.status,
                headers,
                body
            }));
    }

    private detectResponseType(contentType: string | null): 'json' | 'text' | 'blob' {
        if (!contentType) {
            return 'text';
        }

        const ct = contentType.toLowerCase();

        if (ct.includes('application/json')) {
            return 'json';
        }

        if (ct.startsWith('text/')) {
            return 'text';
        }

        if (ct.includes('application/')) {
            return 'blob';
        }

        return 'text';
    }

    private parseErrorBody<T>(response: Response): Promise<T> {
        return response.text()
            .then((text) => {
                let body: unknown = null;
                if (text !== '') {
                    try {
                        body = JSON.parse(text);
                    } catch {
                        body = text;
                    }
                }
                return body as T;
            });
    }

    private parseBody<T>(response: Response, responseType: string): Promise<T> {
        switch (responseType) {
            case 'json':
                return response.json();
            case 'text':
                return response.text() as Promise<T>;
            case 'blob':
                return response.blob() as Promise<T>;
            case 'arraybuffer':
                return response.arrayBuffer() as Promise<T>;
            default:
                return response.json();
        }
    }
}