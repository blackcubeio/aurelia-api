/**
 * The pagination of a list, in the response headers: Yii3's (yiisoft/http, Header::X_PAGINATION_*)
 */
export enum PaginationHeader {
    Limit = 'X-Pagination-Limit',
    CurrentPage = 'X-Pagination-Current-Page',
    TotalPages = 'X-Pagination-Total-Pages',
    TotalCount = 'X-Pagination-Total-Count',
}

/**
 * The query parameters of the page asked, when the configuration names none (pagination)
 */
export enum PaginationParam {
    CurrentPage = 'page',
    Limit = 'per-page',
}

/**
 * The values of a pagination whose header is missing: one page, the first
 */
export enum PaginationDefault {
    CurrentPage = 1,
    TotalPages = 1,
}
