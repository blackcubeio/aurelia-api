/**
 * The HTTP statuses the API layer reads
 */
export enum HttpStatus {
    NoContent = 204,
    BadRequest = 400,
    UnprocessableContent = 422,
}

/**
 * The response headers the API layer reads
 */
export enum ResponseHeader {
    RetryAfter = 'Retry-After',
    Vary = 'Vary',
}
