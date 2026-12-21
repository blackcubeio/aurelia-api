<?php

declare(strict_types=1);

/**
 * @copyright 2010-2026 Blackcube - Philippe Gaultier
 * @license https://www.blackcube.io/license
 * @link https://www.blackcube.io
 */

/**
 * THE PHP SERVER OF THE TESTS OF @blackcube/aurelia-api — the routes of `test/server` (NestJS) in plain PHP, under the
 * built-in server (`php -S`), HTTP only: the query string and the form bodies read by PHP's own parser ($_GET, $_POST),
 * as a PHP application reads them. Its state (refresh tokens, counts) lives in a file: PHP starts again at each request.
 * Started by `test/global-setup.ts`.
 */

const STATE_FILE = __DIR__ . '/../../.tmp/php-server-state.json';
const REFRESH_COOKIE = 'refreshToken';
const EXPOSED_HEADERS = 'X-Pagination-Total-Count, X-Pagination-Limit, X-Pagination-Current-Page, X-Pagination-Total-Pages, Vary';

/**
 * The state of the server between two requests: the account of each refresh token, the count of refreshes and of
 * answers.
 */
function readState(): array
{
    $state = [
        'accountOfRefresh' => [],
        'refreshes' => 0,
        'itemsServed' => 0,
        'variedServed' => 0,
    ];
    if (file_exists(STATE_FILE) === true) {
        $stored = json_decode((string) file_get_contents(STATE_FILE), true);
        if (is_array($stored) === true) {
            $state = array_merge($state, $stored);
        }
    }
    return $state;
}

function writeState(array $state): void
{
    file_put_contents(STATE_FILE, json_encode($state));
}

/**
 * A header of the request, whatever its case; null when absent.
 */
function requestHeader(string $name): ?string
{
    $found = null;
    foreach (getallheaders() as $headerName => $headerValue) {
        if (strtolower($headerName) === strtolower($name)) {
            $found = $headerValue;
        }
    }
    return $found;
}

function encodeBase64Url(string $text): string
{
    return rtrim(strtr(base64_encode($text), '+/', '-_'), '=');
}

/**
 * An access token shaped as a JWT — the client reads its `exp` —, expiring in `ttl` seconds. Not signed: the server of
 * the tests checks its claims only.
 */
function accessTokenOf(string $account, int $ttl): string
{
    $header = encodeBase64Url(json_encode([
        'alg' => 'none',
        'typ' => 'JWT',
    ]));
    $payload = encodeBase64Url(json_encode([
        'sub' => $account,
        'exp' => time() + $ttl,
        'jti' => bin2hex(random_bytes(8)),
    ]));
    return $header . '.' . $payload . '.test';
}

/**
 * The identity of the bearer of the request: its account and its token, null when it is missing or expired.
 */
function identityOf(): ?array
{
    $identity = null;
    $authorization = requestHeader('Authorization') ?? '';
    if (str_starts_with($authorization, 'Bearer ') === true) {
        $token = substr($authorization, 7);
        $parts = explode('.', $token);
        if (count($parts) === 3) {
            $claims = json_decode((string) base64_decode(strtr($parts[1], '-_', '+/')), true);
            if (is_array($claims) === true && is_string($claims['sub'] ?? null) === true && is_int($claims['exp'] ?? null) === true && $claims['exp'] > time()) {
                $identity = [
                    'id' => $claims['sub'],
                    'token' => $token,
                ];
            }
        }
    }
    return $identity;
}

/**
 * The body of a JSON request, an empty object when there is none.
 */
function jsonBody(): array
{
    $decoded = json_decode((string) file_get_contents('php://input'), true);
    $body = [];
    if (is_array($decoded) === true) {
        $body = $decoded;
    }
    return $body;
}

/**
 * The body of the request as PHP gives it: $_POST for a form, the decoded JSON otherwise.
 */
function requestBody(): array
{
    $contentType = requestHeader('Content-Type') ?? '';
    $body = jsonBody();
    if (str_starts_with($contentType, 'application/x-www-form-urlencoded') === true) {
        $body = $_POST;
    }
    return $body;
}

/**
 * The Set-Cookie of the refresh token, with the attributes of the bridges: httpOnly, Secure, SameSite=None, on `/`.
 */
function refreshCookie(string $refreshToken, int $expiresAt): string
{
    return REFRESH_COOKIE . '=' . $refreshToken . '; Path=/; HttpOnly; Secure; SameSite=None; Expires=' . gmdate('D, d M Y H:i:s', $expiresAt) . ' GMT';
}

/**
 * An answer: its status, its JSON body (an empty array is an object), its headers.
 */
function answer(int $status, array $body, array $headers = []): array
{
    if (count($body) === 0) {
        $body = new stdClass();
    }
    return [
        'status' => $status,
        'body' => $body,
        'headers' => $headers,
    ];
}

function unauthorized(): array
{
    return answer(401, [
        'message' => 'Unauthorized',
        'statusCode' => 401,
    ]);
}

/**
 * The public routes: the login, the refresh and the logout of the bridges, the count of refreshes. Null when the
 * route is not one of them.
 */
function servePublic(string $route, array &$state): ?array
{
    $served = null;
    switch ($route) {
        case 'POST /api/auth/login':
            $credentials = jsonBody();
            $account = (string) ($credentials['account'] ?? '');
            $refreshToken = bin2hex(random_bytes(16));
            $state['accountOfRefresh'][$refreshToken] = $account;
            $served = answer(200, [
                'token' => accessTokenOf($account, (int) ($credentials['ttl'] ?? 0)),
            ], [
                'Set-Cookie: ' . refreshCookie($refreshToken, time() + 3600),
            ]);
            break;
        case 'GET /api/auth/refreshes':
            $served = answer(200, [
                'count' => $state['refreshes'],
            ]);
            break;
        case 'POST /api/auth/refresh':
            $refreshToken = $_COOKIE[REFRESH_COOKIE] ?? null;
            $account = $state['accountOfRefresh'][$refreshToken ?? ''] ?? null;
            if ($refreshToken === null) {
                $served = answer(401, [
                    'message' => 'no_refresh',
                    'statusCode' => 401,
                ]);
            } elseif ($account === null) {
                $served = answer(401, [
                    'message' => 'invalid_refresh',
                    'statusCode' => 401,
                ]);
            } else {
                $state['refreshes'] = $state['refreshes'] + 1;
                $served = answer(200, [
                    'token' => accessTokenOf($account, 3600),
                ]);
            }
            break;
        case 'POST /api/auth/logout':
            $served = answer(200, [
                'ok' => true,
            ], [
                'Set-Cookie: ' . refreshCookie('', 0),
            ]);
            break;
        default:
            $served = null;
            break;
    }
    return $served;
}

/**
 * The routes behind the bearer: each one gives back what it received.
 */
function serveGuarded(string $method, string $path, array $identity, array &$state): array
{
    $route = $method . ' ' . $path;
    $itemId = null;
    if (preg_match('#^/api/items/([^/]+)$#', $path, $matches) === 1) {
        $itemId = rawurldecode($matches[1]);
        $route = $method . ' /api/items/:id';
    }
    switch ($route) {
        case 'GET /api/items':
            $state['itemsServed'] = $state['itemsServed'] + 1;
            $served = answer(200, [
                'query' => (object) $_GET,
                'served' => $state['itemsServed'],
            ], [
                'X-Pagination-Total-Count: 45',
                'X-Pagination-Limit: ' . ($_GET['per-page'] ?? '20'),
                'X-Pagination-Current-Page: ' . ($_GET['page'] ?? '1'),
                'X-Pagination-Total-Pages: 3',
            ]);
            break;
        case 'GET /api/items/:id':
            $served = answer(200, [
                'id' => $itemId,
                'query' => (object) $_GET,
            ]);
            break;
        case 'POST /api/items':
            $creation = requestBody();
            if (($creation['email'] ?? null) === 'silent') {
                $served = [
                    'status' => 401,
                    'body' => null,
                    'headers' => [],
                ];
            } elseif (($creation['email'] ?? null) === 'taken') {
                $served = answer(422, [
                    'type' => 'about:blank',
                    'title' => 'Unprocessable Content',
                    'status' => 422,
                    'detail' => 'Invalid fields.',
                    'instance' => '/api/items',
                    'errors' => [
                        [
                            'pointer' => '#/email',
                            'detail' => 'taken',
                        ],
                    ],
                ], [
                    'Content-Type: application/problem+json',
                ]);
            } else {
                $served = answer(201, [
                    'body' => (object) $creation,
                ]);
            }
            break;
        case 'DELETE /api/items/:id':
            $served = answer(200, [
                'params' => [
                    'id' => $itemId,
                ],
                'body' => (object) jsonBody(),
                'query' => (object) $_GET,
            ]);
            break;
        case 'GET /api/me':
            $served = answer(200, $identity);
            break;
        case 'GET /api/varied':
            $state['variedServed'] = $state['variedServed'] + 1;
            $served = answer(200, [
                'account' => $identity['id'],
                'language' => requestHeader('Accept-Language'),
                'served' => $state['variedServed'],
            ], [
                'Vary: Authorization, Accept-Language',
            ]);
            break;
        case 'GET /api/varied/star':
            $state['variedServed'] = $state['variedServed'] + 1;
            $served = answer(200, [
                'served' => $state['variedServed'],
            ], [
                'Vary: *',
            ]);
            break;
        case 'GET /api/echo/headers':
            $served = answer(200, [
                'authorization' => requestHeader('Authorization'),
                'xRequestedWith' => requestHeader('X-Requested-With'),
                'xRequestedFor' => requestHeader('X-Requested-For'),
                'xCsrfToken' => requestHeader('X-CSRF-Token'),
            ]);
            break;
        case 'GET /api/echo/url':
            $served = answer(200, [
                'url' => $_SERVER['REQUEST_URI'],
            ]);
            break;
        case 'POST /api/echo/raw':
            $served = answer(200, [
                'contentType' => requestHeader('Content-Type'),
                'raw' => (string) file_get_contents('php://input'),
            ]);
            break;
        default:
            $served = answer(404, [
                'message' => 'Not Found',
                'statusCode' => 404,
            ]);
            break;
    }
    return $served;
}

/**
 * The request served: a preflight answered by the CORS, a public route, a route behind the bearer (401 without it).
 */
function serve(array &$state): array
{
    $method = $_SERVER['REQUEST_METHOD'];
    $path = (string) parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH);
    $served = null;
    if ($method === 'OPTIONS') {
        $served = answer(204, [], [
            'Access-Control-Allow-Methods: ' . (requestHeader('Access-Control-Request-Method') ?? 'GET'),
            'Access-Control-Allow-Headers: ' . (requestHeader('Access-Control-Request-Headers') ?? ''),
        ]);
    } else {
        $served = servePublic($method . ' ' . $path, $state);
    }
    if ($served === null) {
        $identity = identityOf();
        if ($identity === null) {
            $served = unauthorized();
        } else {
            $served = serveGuarded($method, $path, $identity, $state);
        }
    }
    return $served;
}

$state = readState();
$served = serve($state);
writeState($state);

$origin = requestHeader('Origin');
if ($origin !== null) {
    header('Access-Control-Allow-Origin: ' . $origin);
    header('Access-Control-Allow-Credentials: true');
    header('Access-Control-Expose-Headers: ' . EXPOSED_HEADERS);
}
http_response_code($served['status']);
header('Content-Type: application/json');
foreach ($served['headers'] as $headerLine) {
    header($headerLine);
}
if ($served['status'] !== 204 && $served['body'] !== null) {
    echo json_encode($served['body'], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE);
}

return true;
