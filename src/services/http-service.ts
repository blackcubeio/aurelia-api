import {DI, ILogger, resolve} from 'aurelia';
import {HttpClientConfiguration, IHttpClient} from '@aurelia/fetch-client';
import {IHttpRequest, IHttpResponse, ITransport} from '../interfaces/api';
import {Transport} from '../enums/api';
import {IBleetConfiguration} from '../configure';

export interface IHttpService extends HttpService {}
export const IHttpService = DI.createInterface<IHttpService>(
    'IHttpService',
    (x) => x.singleton(HttpService)
);

export class HttpService implements ITransport {
    public readonly type = Transport.Http;
    public constructor(
        private readonly logger: ILogger = resolve(ILogger).scopeTo('HttpService'),
        private readonly httpClient: IHttpClient = resolve(IHttpClient),
        private readonly config: IBleetConfiguration = resolve(IBleetConfiguration),
    ) {
        this.logger.trace('constructor');
        // the headers come from the codecs (RequestCodec is a global codec); credentials is a fetch option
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

    public prepareRequest(ctx: IHttpRequest): IHttpRequest {
        const baseUrl = this.config.getBaseUrl(Transport.Http);
        let url = baseUrl + ctx.url;
        const pathParams = ctx.pathParams ?? {};

        if (ctx.data instanceof FormData) {
            const paramPattern = /:[a-zA-Z_][a-zA-Z0-9_-]*/g;
            const matches = ctx.url.match(paramPattern) ?? [];

            for (const match of matches) {
                const paramName = match.slice(1);
                if (paramName in pathParams) {
                    url = url.replace(match, encodeURIComponent(String(pathParams[paramName])));
                }
            }

            return {
                url,
                method: ctx.method,
                headers: ctx.headers,
                data: ctx.data
            };
        }

        const remainingData = {...ctx.data};

        const paramPattern = /:[a-zA-Z_][a-zA-Z0-9_-]*/g;
        const matches = ctx.url.match(paramPattern) ?? [];

        // a value taken from the body leaves the body; a body field named like a path param given apart stays
        for (const match of matches) {
            const paramName = match.slice(1);
            const fromPathParams = paramName in pathParams;
            const value = fromPathParams ? pathParams[paramName] : remainingData[paramName];
            url = url.replace(match, encodeURIComponent(String(value)));
            if (fromPathParams === false) {
                delete remainingData[paramName];
            }
        }

        return {
            url,
            method: ctx.method,
            headers: ctx.headers,
            data: remainingData
        };
    }

    public execute<T>(
        ctx: IHttpRequest,
        responseType: 'json' | 'text' | 'blob' | 'arraybuffer' | 'auto' = 'json'
    ): Promise<IHttpResponse<T>> {
        this.logger.trace('execute', ctx.method, ctx.url);

        const hasBody = ['POST', 'PATCH', 'PUT', 'DELETE'].includes(ctx.method.toUpperCase());
        const headers = { ...ctx.headers };

        const init: RequestInit = {
            method: ctx.method.toUpperCase(),
        };

        if (hasBody && ctx.data) {
            if (ctx.data instanceof FormData) {
                delete headers['Content-Type'];
                init.body = ctx.data;
            } else if (Object.keys(ctx.data).length > 0) {
                init.body = JSON.stringify(ctx.data);
            }
        }

        init.headers = headers;

        return this.httpClient.fetch(ctx.url, init)
            .then((response) => this.parseResponse<T>(response, responseType));
    }

    private parseResponse<T>(response: Response, responseType: string): Promise<IHttpResponse<T>> {
        const headers: Record<string, string> = {};
        response.headers.forEach((value, key) => {
            headers[key] = value;
        });

        // an error answered in JSON is read as JSON whatever the expected type (blob, text): its message is kept
        const isJsonError = response.ok === false
            && (response.headers.get('Content-Type') ?? '').toLowerCase().includes('application/json');
        let effectiveType: string = responseType;
        if (isJsonError === true) {
            effectiveType = 'json';
        } else if (responseType === 'auto') {
            effectiveType = this.detectResponseType(response.headers.get('Content-Type'));
        }

        return this.parseBody<T>(response, effectiveType)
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