import { HttpStatus, ResponseHeader } from '../enums/http';
import { extractHeader } from '../helpers/headers';
import type { IHttpResponse, IProblem, IProblemError } from '../interfaces/api';

/**
 * A refusal of the server (a problem, RFC 9457): its status, its Retry-After (seconds) for a 429, and the invalid
 * fields of a 400 / 422 (IProblem.errors, a JSON Pointer each: `#/email`) — what a page needs to complete itself under
 * the right field. The ApiService rejects with it every response whose status is an error; a transport that fails
 * (timeout, network) rejects with a plain Error.
 */
export class ApiRefusal extends Error {
    public constructor(
        public readonly statusCode: number,
        public readonly retryAfter: number,
        public readonly errors: IProblemError[] = [],
    ) {
        super(`HTTP ${statusCode}`);
    }

    /**
     * The refusal of a response: its status, its Retry-After, the errors of its problem when it carries some
     */
    public static convertResponse(response: IHttpResponse): ApiRefusal {
        const body = response.body;
        const problem = typeof body === 'object' && body !== null && 'errors' in body ? body as IProblem : null;
        return new ApiRefusal(response.statusCode, Number(extractHeader(response.headers, ResponseHeader.RetryAfter) ?? 0), problem?.errors ?? []);
    }

    /**
     * The body of a response that has the expected status; any other status is a refusal
     */
    public static extractBody<T>(response: IHttpResponse<T>, expected: number): T {
        if (response.statusCode !== expected) {
            throw ApiRefusal.convertResponse(response);
        }
        return response.body;
    }

    /**
     * The text of a response read as text (toText(): a 202 or a 204 has no body to parse as JSON) that has the
     * expected status; any other status is a refusal, its problem parsed back from the text so that the page gets its
     * errors — a text that is not JSON is kept as it is, the status says enough
     */
    public static extractText(response: IHttpResponse<string>, expected: number): string {
        if (response.statusCode !== expected) {
            let body: unknown = response.body;
            if (typeof body === 'string' && body.startsWith('{') === true) {
                try {
                    body = JSON.parse(body);
                } catch {
                    body = response.body;
                }
            }
            throw ApiRefusal.convertResponse({ ...response, body });
        }
        return response.body;
    }

    /**
     * A 204 expected; any other status is a refusal (extractText)
     */
    public static noContent(response: IHttpResponse<string>): void {
        ApiRefusal.extractText(response, HttpStatus.NoContent);
    }

    /**
     * Whether the refusal is a 422 naming this field (`#/email`…): what a page puts under the field
     */
    public names(pointer: string): boolean {
        return this.statusCode === HttpStatus.UnprocessableContent && this.errors.some((error) => {
            return error.pointer === pointer;
        });
    }

    /**
     * Whether the refusal is a 422 saying this of a field: what tells two refusals of the same field apart
     */
    public says(detail: string): boolean {
        return this.statusCode === HttpStatus.UnprocessableContent && this.errors.some((error) => {
            return error.detail === detail;
        });
    }
}
