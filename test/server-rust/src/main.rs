//! THE RUST SERVER OF THE TESTS OF @blackcube/aurelia-api — the routes of `test/server` (NestJS) on axum, served on REST
//! AND on Socket.IO by axum-socketio-rest, the bearer checked on both: what the client talks to in an application.
//! Started by `test/global-setup.ts`, on a free port it writes on its standard output (`READY <port>`).

use std::collections::HashMap;
use std::io::Write;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{OriginalUri, Path, Query};
use axum::http::{HeaderMap, HeaderName, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::{Extension, Json, Router};
use axum_socketio_rest::{
    RestSocketBridge, SocketBearer, SocketIoBearer, SocketIoRestOptions, SocketRoutes, Verb, bearer_guard, bearer_routes,
    refresh_cookie,
};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde::Deserialize;
use serde_json::{Map, Value, json};
use socketioxide::SocketIo;
use socketioxide::extract::{SocketRef, TryData};
use socketioxide::handler::ConnectHandler;
use tower_http::cors::{AllowHeaders, AllowMethods, AllowOrigin, CorsLayer};

/// The identity of a valid access token: its account and the token itself — what tells a refreshed token apart.
#[derive(Clone)]
struct Account {
    id: String,
    token: String,
}

/// The tokens of the application: an access token is valid while it has not expired, a refresh token while it is
/// known; each refresh is counted.
#[derive(Default)]
struct Tokens {
    account_of_refresh: Mutex<HashMap<String, String>>,
    refreshes: AtomicU64,
}

static TOKENS: LazyLock<Arc<Tokens>> = LazyLock::new(|| Arc::new(Tokens::default()));

/// What makes each token unique (the `jti` of an access token, a refresh token).
static SERIAL: AtomicU64 = AtomicU64::new(0);

/// The answers of `/items` and `/varied`: a cached answer repeats its count.
static ITEMS_SERVED: AtomicU64 = AtomicU64::new(0);
static VARIED_SERVED: AtomicU64 = AtomicU64::new(0);

/// Seconds since the epoch.
fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|elapsed| elapsed.as_secs() as i64).unwrap_or(0)
}

/// An access token shaped as a JWT — the client reads its `exp` —, expiring in `ttl` seconds (negative: already
/// expired). Not signed: the server of the tests checks its claims only.
fn access_token_of(account: &str, ttl: i64) -> String {
    let serial = SERIAL.fetch_add(1, Ordering::SeqCst);
    let header = URL_SAFE_NO_PAD.encode(json!({ "alg": "none", "typ": "JWT" }).to_string());
    let payload = URL_SAFE_NO_PAD.encode(json!({ "sub": account, "exp": now() + ttl, "jti": serial }).to_string());
    format!("{header}.{payload}.test")
}

impl Tokens {
    fn issue_refresh(&self, account: &str) -> String {
        let refresh_token = format!("refresh-{}-{}", now(), SERIAL.fetch_add(1, Ordering::SeqCst));
        if let Ok(mut accounts) = self.account_of_refresh.lock() {
            accounts.insert(refresh_token.clone(), account.to_string());
        }
        refresh_token
    }
}

impl SocketIoBearer for Tokens {
    type User = Account;

    async fn verify(&self, access_token: &str) -> Option<Account> {
        let claims = access_token
            .split('.')
            .nth(1)
            .and_then(|part| URL_SAFE_NO_PAD.decode(part).ok())
            .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
            .unwrap_or(Value::Null);
        match (claims["sub"].as_str(), claims["exp"].as_i64()) {
            (Some(account), Some(expiry)) if expiry > now() => Some(Account {
                id: account.to_string(),
                token: access_token.to_string(),
            }),
            _ => None,
        }
    }

    async fn refresh(&self, refresh_token: &str) -> Option<String> {
        let account = self
            .account_of_refresh
            .lock()
            .ok()
            .and_then(|accounts| accounts.get(refresh_token).cloned());
        account.map(|account| {
            self.refreshes.fetch_add(1, Ordering::SeqCst);
            access_token_of(&account, 3600)
        })
    }
}

/// The refusal of the handshake: socket.io gives it to the client as `connect_error`.
#[derive(Debug)]
struct Refused;

impl std::fmt::Display for Refused {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Unauthorized")
    }
}

#[derive(Deserialize)]
struct Credentials {
    account: String,
    ttl: i64,
}

/// The login of the application (REST only): an access token expiring in `ttl` seconds, the refresh cookie.
async fn login(Json(credentials): Json<Credentials>) -> Response {
    let refresh_token = TOKENS.issue_refresh(&credentials.account);
    let cookie = refresh_cookie(&refresh_token, now() + 3600);
    let token = access_token_of(&credentials.account, credentials.ttl);
    ([(header::SET_COOKIE, cookie)], Json(json!({ "token": token }))).into_response()
}

async fn refreshes() -> Json<Value> {
    Json(json!({ "count": TOKENS.refreshes.load(Ordering::SeqCst) }))
}

/// A page of a list: its pagination in the headers of Yii3; `served` counts the answers — a cached one repeats it.
async fn list_items(Query(query): Query<Map<String, Value>>) -> Response {
    let served = ITEMS_SERVED.fetch_add(1, Ordering::SeqCst) + 1;
    let limit = query.get("per-page").and_then(Value::as_str).unwrap_or("20").to_string();
    let page = query.get("page").and_then(Value::as_str).unwrap_or("1").to_string();
    (
        [
            ("x-pagination-total-count", "45".to_string()),
            ("x-pagination-limit", limit),
            ("x-pagination-current-page", page),
            ("x-pagination-total-pages", "3".to_string()),
        ],
        Json(json!({ "query": query, "served": served })),
    )
        .into_response()
}

async fn get_item(Path(id): Path<String>, Query(query): Query<Map<String, Value>>) -> Json<Value> {
    Json(json!({ "id": id, "query": query }))
}

/// A creation: refused by a problem (RFC 9457) naming `#/email` when the email is `taken`, by a 401 without body when
/// it is `silent`.
async fn create_item(Json(creation): Json<Map<String, Value>>) -> Response {
    let taken = creation.get("email") == Some(&json!("taken"));
    let silent = creation.get("email") == Some(&json!("silent"));
    match taken {
        _ if silent => StatusCode::UNAUTHORIZED.into_response(),
        true => (
            StatusCode::UNPROCESSABLE_ENTITY,
            Json(json!({
                "type": "about:blank",
                "title": "Unprocessable Content",
                "status": 422,
                "detail": "Invalid fields.",
                "instance": "/api/items",
                "errors": [{ "pointer": "#/email", "detail": "taken" }],
            })),
        )
            .into_response(),
        false => (StatusCode::CREATED, Json(json!({ "body": creation }))).into_response(),
    }
}

async fn delete_item(
    Path(params): Path<Map<String, Value>>,
    Query(query): Query<Map<String, Value>>,
    body: Option<Json<Map<String, Value>>>,
) -> Json<Value> {
    let body = body.map(|Json(body)| body).unwrap_or_default();
    Json(json!({ "params": params, "body": body, "query": query }))
}

/// The identity the bearer guard attached: the account and the token checked — on the socket, the token it adopted.
async fn me(Extension(account): Extension<Account>) -> Json<Value> {
    Json(json!({ "id": account.id, "token": account.token }))
}

/// The answer of an account in a language: `Vary: Authorization, Accept-Language`.
async fn varied(Extension(account): Extension<Account>, headers: HeaderMap) -> Response {
    let served = VARIED_SERVED.fetch_add(1, Ordering::SeqCst) + 1;
    let language = headers.get(header::ACCEPT_LANGUAGE).and_then(|value| value.to_str().ok());
    (
        [(header::VARY, "Authorization, Accept-Language")],
        Json(json!({ "account": account.id, "language": language, "served": served })),
    )
        .into_response()
}

/// An answer that varies on anything: `Vary: *`.
async fn star() -> Response {
    let served = VARIED_SERVED.fetch_add(1, Ordering::SeqCst) + 1;
    ([(header::VARY, "*")], Json(json!({ "served": served }))).into_response()
}

/// The text of a header of the request, `null` when absent.
fn header_of(headers: &HeaderMap, name: &str) -> Value {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(|value| Value::String(value.to_string()))
        .unwrap_or(Value::Null)
}

/// The headers a REST request arrived with (REST only: on the socket, the headers are those of the socket).
async fn echo_headers(headers: HeaderMap) -> Json<Value> {
    Json(json!({
        "authorization": header_of(&headers, "authorization"),
        "xRequestedWith": header_of(&headers, "x-requested-with"),
        "xRequestedFor": header_of(&headers, "x-requested-for"),
        "xCsrfToken": header_of(&headers, "x-csrf-token"),
    }))
}

/// The URL as the browser sent it, its query string undecoded.
async fn echo_url(OriginalUri(uri): OriginalUri) -> Json<Value> {
    let url = uri.path_and_query().map(|path| path.as_str().to_string()).unwrap_or_default();
    Json(json!({ "url": url }))
}

/// The body as the browser sent it, before any parser.
async fn echo_raw(headers: HeaderMap, body: Bytes) -> Json<Value> {
    Json(json!({
        "contentType": header_of(&headers, "content-type"),
        "raw": String::from_utf8_lossy(&body),
    }))
}

/// The routes of the tests, under the bearer guard but the login; `items` and `me` on REST and on the socket, the
/// others on REST only.
fn routes() -> SocketRoutes {
    let guarded = SocketRoutes::new()
        .route(Verb::Get, "/items", list_items)
        .route(Verb::Get, "/items/:id", get_item)
        .route(Verb::Post, "/items", create_item)
        .route(Verb::Delete, "/items/:id", delete_item)
        .route(Verb::Get, "/me", me)
        .http(Verb::Get, "/varied", varied)
        .http(Verb::Get, "/varied/star", star)
        .http(Verb::Get, "/echo/headers", echo_headers)
        .http(Verb::Get, "/echo/url", echo_url)
        .http(Verb::Post, "/echo/raw", echo_raw)
        .route_layer(bearer_guard(TOKENS.clone()));
    let public = SocketRoutes::new()
        .http(Verb::Post, "/auth/login", login)
        .http(Verb::Get, "/auth/refreshes", refreshes);
    guarded.merge(public).merge(bearer_routes(TOKENS.clone()))
}

/// The application on a free port: the routes nested under `/api`, the gateway of `/test` admitting by the bearer and
/// serving the bridge; the browser of the tests is on another origin: CORS with credentials, the pagination headers
/// and `Vary` exposed.
#[tokio::main]
async fn main() {
    let (api, channels) = routes().into_parts();
    let router: Router = Router::new().nest("/api", api);
    let options = SocketIoRestOptions {
        prefix: "/api".to_string(),
        bearer: Some(SocketBearer::new(TOKENS.clone())),
        headers_of: None,
        error_of: None,
    };
    let bridge = RestSocketBridge::new(router.clone(), channels, options);
    let (layer, io) = SocketIo::new_layer();
    let gateway = bridge.clone();
    let admission = bridge.clone();
    io.ns(
        "/test",
        (move |socket: SocketRef| {
            let gateway = gateway.clone();
            async move {
                gateway.serve(&socket);
            }
        })
        .with(move |socket: SocketRef, TryData(auth): TryData<Value>| {
            let admission = admission.clone();
            async move {
                match admission.admit(&socket, &auth.unwrap_or(Value::Null)).await {
                    true => Ok(()),
                    false => Err(Refused),
                }
            }
        }),
    );
    let cors = CorsLayer::new()
        .allow_origin(AllowOrigin::mirror_request())
        .allow_credentials(true)
        .allow_methods(AllowMethods::mirror_request())
        .allow_headers(AllowHeaders::mirror_request())
        .expose_headers([
            HeaderName::from_static("x-pagination-total-count"),
            HeaderName::from_static("x-pagination-limit"),
            HeaderName::from_static("x-pagination-current-page"),
            HeaderName::from_static("x-pagination-total-pages"),
            header::VARY,
        ]);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.expect("port");
    let port = listener.local_addr().expect("address").port();
    println!("READY {port}");
    std::io::stdout().flush().expect("stdout");
    axum::serve(listener, router.layer(layer).layer(cors)).await.expect("serve");
}
