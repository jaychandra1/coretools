//! Premium accounts: email sign-in and the account server's Premium check.
//!
//! There are no license keys. A person signs in with their email (the server
//! mails a one-time code), and the account server — CoreTools' own, see
//! `server/API.md` — says whether that email has Premium. As with the cloud
//! backup (`cloud.rs`), everything network-related lives HERE:
//!
//!   - requests go only to fixed paths on one origin compiled into the build
//!     (`CORETOOLS_ACCOUNT_API`); the webview can't name a URL, and redirects
//!     are never followed, so the session token can't be walked elsewhere;
//!   - the session token lives in the OS keychain and never crosses IPC: the
//!     webview sees the account's email and what it's entitled to, nothing
//!     it could replay against the server;
//!   - the server's answer is the authority while it can be reached. Offline,
//!     the only local evidence accepted is a pass the server signed with
//!     Ed25519 (`CORETOOLS_PREMIUM_PUBKEY` is its public key), checked here
//!     on every read — never a flag the webview or a file could set.
//!
//! What this can't do: the Premium tools run on this device, and anyone who
//! builds CoreTools from source can remove the gate. Server-side Premium
//! endpoints are the only ones that can truly be enforced.
//!
//! Errors are the stable `account_*` tokens of src/lib/premium/types.ts.
//! Server responses are never echoed — only their HTTP status reaches the
//! diagnostics log.

use std::sync::{Mutex, OnceLock, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD};
use base64::Engine as _;
use reqwest::header::ACCEPT;
use reqwest::{Method, StatusCode, Url};
use ring::signature::{UnparsedPublicKey, ED25519};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::cloud::{self, BodyError};

/// The account server's origin (`https://…`, no path), injected at build
/// time (see DEPLOYMENT.md). Without it the build has no accounts.
const API_BASE: Option<&str> = option_env!("CORETOOLS_ACCOUNT_API");
/// The server's pass-signing public key: raw 32-byte Ed25519, standard
/// base64. Without it, Premium works online only (no offline pass).
const PUBKEY: Option<&str> = option_env!("CORETOOLS_PREMIUM_PUBKEY");

/// Renaming these orphans existing sign-ins, and the Windows uninstaller
/// deletes the entry by name (installer/hooks.nsh) — change both together.
const KEYRING_SERVICE: &str = "io.coretools.account";
const KEYRING_USER: &str = "session";

const PATH_REQUEST_CODE: &str = "/api/auth/request-code";
const PATH_VERIFY_CODE: &str = "/api/auth/verify-code";
const PATH_SIGN_OUT: &str = "/api/auth/sign-out";
const PATH_PREMIUM_STATUS: &str = "/api/user/premium-status";
const PATH_PLANS: &str = "/api/plans";
const PATH_PAYMENT_REQUESTS: &str = "/api/billing/payment-requests";
const PATH_PAYMENTS: &str = "/api/billing/payments";
/// The account page, opened in the user's browser. Fixed: no query, so
/// nothing can ride along in it.
const PATH_PORTAL: &str = "/account/";

/// Sign-in, status and error bodies are a few hundred bytes.
const MAX_SMALL_BODY_BYTES: usize = 16 * 1024;
/// Plans and payment details.
const MAX_CATALOG_BYTES: usize = 64 * 1024;
/// At most 50 payments, each with its payment details.
const MAX_PAYMENTS_BYTES: usize = 256 * 1024;
/// Opening a Premium tool waits on the check, so it gives up well before
/// the shared client's minute and falls back to the stored pass.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(20);
/// Signing out tells the server best effort; it never holds the user up long.
const SIGN_OUT_TIMEOUT: Duration = Duration::from_secs(5);
/// How far in the future a pass's `iat` may be (clock differences).
const MAX_CLOCK_SKEW_SECS: i64 = 5 * 60;
const MAX_PASS_LEN: usize = 4096;
const MAX_TOKEN_LEN: usize = 512;
const MAX_EMAIL_LEN: usize = 254;
const MAX_TIMESTAMP_LEN: usize = 40;

const UNAVAILABLE: &str = "account_unavailable";
const NETWORK: &str = "account_network";
const SIGNED_OUT: &str = "account_signed_out";
const SERVER: &str = "account_server";
const BAD_RESPONSE: &str = "account_bad_response";
/// The OS keychain (Credential Manager, Keychain, Secret Service) refused.
const KEYCHAIN: &str = "account_keychain";

// ---- wire types ----------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Plan {
    Free,
    Premium,
    Team,
    Enterprise,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum PremiumStatus {
    None,
    Active,
    Revoked,
    Expired,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Interval {
    Lifetime,
    Year,
    Month,
}

/// `AccountSnapshot` in src/lib/premium/types.ts, field for field.
#[derive(Serialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AccountSnapshot {
    email: String,
    premium: bool,
    plan: Plan,
    status: PremiumStatus,
    interval: Option<Interval>,
    expires_at: Option<String>,
    valid_until: Option<String>,
    checked_at: Option<String>,
    offline: bool,
}

/// The keychain entry. `token` is the bearer session; `pass` the last
/// verified Premium pass; `checked_at` the last successful check. No
/// `Debug`: nothing should be able to print the token.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSession {
    email: String,
    token: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pass: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checked_at: Option<String>,
}

#[derive(Deserialize)]
struct ErrorBody {
    error: String,
}

#[derive(Deserialize)]
struct SignedIn {
    token: String,
    email: String,
}

/// GET /api/user/premium-status. Unknown fields (`purchaseDate`) are ignored;
/// an unknown plan, status or interval fails the parse.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PremiumStatusAnswer {
    email: String,
    premium: bool,
    plan: Plan,
    status: PremiumStatus,
    #[serde(default)]
    interval: Option<Interval>,
    #[serde(default)]
    expires_at: Option<String>,
    #[serde(default)]
    pass: Option<String>,
}

/// The signed statement inside a pass (server/API.md → "The Premium pass").
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(rename_all = "camelCase")]
struct PassClaims {
    v: u32,
    uid: String,
    email: String,
    plan: Plan,
    #[serde(default)]
    interval: Option<Interval>,
    #[serde(default)]
    premium_until: Option<i64>,
    iat: i64,
    exp: i64,
}

// ---- configuration ---------------------------------------------------------------

fn api_base() -> Result<Url, String> {
    parse_api_base(API_BASE, cfg!(debug_assertions))
}

/// The configured origin, if it is one: https (or, in debug builds only,
/// plain http to this machine for a local server), a host, and nothing else
/// — no credentials, path, query or fragment.
fn parse_api_base(raw: Option<&str>, allow_loopback_http: bool) -> Result<Url, String> {
    let raw = raw.map(str::trim).filter(|value| !value.is_empty());
    let url = raw
        .and_then(|value| Url::parse(value.trim_end_matches('/')).ok())
        .ok_or(UNAVAILABLE)?;
    let scheme_ok = match url.scheme() {
        "https" => true,
        "http" => allow_loopback_http && matches!(url.host_str(), Some("localhost" | "127.0.0.1")),
        _ => false,
    };
    let origin_only = url.host_str().is_some_and(|host| !host.is_empty())
        && url.username().is_empty()
        && url.password().is_none()
        && url.path() == "/"
        && url.query().is_none()
        && url.fragment().is_none();
    if scheme_ok && origin_only {
        Ok(url)
    } else {
        Err(UNAVAILABLE.into())
    }
}

fn public_key() -> Option<[u8; 32]> {
    PUBKEY.and_then(decode_public_key)
}

fn decode_public_key(raw: &str) -> Option<[u8; 32]> {
    STANDARD.decode(raw.trim()).ok()?.try_into().ok()
}

// ---- input checks ------------------------------------------------------------------

/// Trimmed and lower-cased, as the server stores it. One `@` with something
/// on both sides, no spaces or control characters, at most 254 characters.
fn normalize_email(raw: &str) -> Result<String, String> {
    let email = raw.trim().to_lowercase();
    let well_formed = email.len() <= MAX_EMAIL_LEN
        && !email.chars().any(|c| c.is_whitespace() || c.is_control())
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && !domain.is_empty() && !domain.contains('@')
        });
    if well_formed {
        Ok(email)
    } else {
        Err("account_invalid_email".into())
    }
}

/// Exactly six ASCII digits.
fn validate_code(raw: &str) -> Result<String, String> {
    let code = raw.trim();
    if code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()) {
        Ok(code.to_string())
    } else {
        Err("account_invalid_code".into())
    }
}

/// A plan a payment can be asked for.
fn validate_plan(raw: &str) -> Result<&'static str, String> {
    match raw {
        "lifetime" => Ok("lifetime"),
        "year" => Ok("year"),
        "month" => Ok("month"),
        _ => Err("account_plan_unavailable".into()),
    }
}

/// A session token goes into a header: visible ASCII only, bounded.
fn validate_token(token: String) -> Result<String, String> {
    let ok = !token.is_empty()
        && token.len() <= MAX_TOKEN_LEN
        && token.bytes().all(|b| b.is_ascii_graphic());
    if ok {
        Ok(token)
    } else {
        Err(BAD_RESPONSE.into())
    }
}

/// An ISO 8601 time from the server, shown to the user: bounded and made of
/// the characters such a time uses, or dropped.
fn clean_timestamp(value: String) -> Option<String> {
    let ok = !value.is_empty()
        && value.len() <= MAX_TIMESTAMP_LEN
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b':' | b'.' | b'+' | b'-'));
    ok.then_some(value)
}

// ---- time ------------------------------------------------------------------------

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
        .unwrap_or(0)
}

/// Days since 1970-01-01 → (year, month, day), proleptic Gregorian (UTC).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let month = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = yoe + era * 400 + i64::from(month <= 2);
    (year, month, day)
}

/// Unix seconds → `YYYY-MM-DDTHH:MM:SSZ`. Clamped to years 1970–9999, which
/// is all a pass's times can sensibly be.
fn iso(secs: i64) -> String {
    let secs = secs.clamp(0, 253_402_300_799);
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let rem = secs.rem_euclid(86_400);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z",
        rem / 3600,
        (rem % 3600) / 60,
        rem % 60
    )
}

// ---- the Premium pass --------------------------------------------------------------

/// The pass's claims, if — and only if — the signature verifies with `key`,
/// it is version 1 for a paid plan, belongs to `email`, was issued no more
/// than five minutes in the future, and hasn't expired at `now`.
fn verify_pass(pass: &str, key: &[u8; 32], email: &str, now: i64) -> Option<PassClaims> {
    if pass.len() > MAX_PASS_LEN {
        return None;
    }
    let (payload, signature) = pass.split_once('.')?;
    if payload.is_empty() || signature.contains('.') {
        return None;
    }
    let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
    UnparsedPublicKey::new(&ED25519, key)
        .verify(payload.as_bytes(), &signature)
        .ok()?;
    let claims: PassClaims = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    let valid = claims.v == 1
        && !claims.uid.is_empty()
        && claims.plan != Plan::Free
        && claims.email.trim().eq_ignore_ascii_case(email.trim())
        && claims.iat <= now.saturating_add(MAX_CLOCK_SKEW_SECS)
        && now < claims.exp;
    valid.then_some(claims)
}

/// What this device knows without asking the server: Premium only on a pass
/// that verifies now.
fn snapshot_from_pass(
    session: &StoredSession,
    key: Option<&[u8; 32]>,
    now: i64,
    offline: bool,
) -> AccountSnapshot {
    let claims = key
        .zip(session.pass.as_deref())
        .and_then(|(key, pass)| verify_pass(pass, key, &session.email, now));
    match claims {
        Some(claims) => AccountSnapshot {
            email: session.email.clone(),
            premium: true,
            plan: claims.plan,
            status: PremiumStatus::Active,
            interval: claims.interval,
            expires_at: claims.premium_until.map(iso),
            valid_until: Some(iso(claims.exp)),
            checked_at: session.checked_at.clone(),
            offline,
        },
        None => AccountSnapshot {
            email: session.email.clone(),
            premium: false,
            plan: Plan::Free,
            status: PremiumStatus::None,
            interval: None,
            expires_at: None,
            valid_until: None,
            checked_at: session.checked_at.clone(),
            offline,
        },
    }
}

/// Turn the server's answer into a snapshot, plus the pass worth keeping
/// for offline use (only one that verifies). The answer must be about the
/// signed-in email and agree with itself.
fn interpret(
    answer: PremiumStatusAnswer,
    email: &str,
    key: Option<&[u8; 32]>,
    now: i64,
) -> Result<(AccountSnapshot, Option<String>), String> {
    if !answer.email.trim().eq_ignore_ascii_case(email) {
        return Err(BAD_RESPONSE.into());
    }
    if answer.premium && (answer.status != PremiumStatus::Active || answer.plan == Plan::Free) {
        return Err(BAD_RESPONSE.into());
    }
    let verified = if answer.premium {
        let checked = key.zip(answer.pass.as_deref()).and_then(|(key, pass)| {
            verify_pass(pass, key, email, now).map(|claims| (pass.to_string(), claims))
        });
        if checked.is_none() && answer.pass.is_some() && key.is_some() {
            // Online Premium still holds — the server said so over TLS — but
            // this pass won't be kept for offline use.
            crate::diagnostics::record("account", "premium pass failed verification");
        }
        checked
    } else {
        None
    };
    let snapshot = AccountSnapshot {
        email: email.to_string(),
        premium: answer.premium,
        plan: if answer.premium {
            answer.plan
        } else {
            Plan::Free
        },
        status: answer.status,
        interval: answer.interval,
        expires_at: answer.expires_at.and_then(clean_timestamp),
        valid_until: verified.as_ref().map(|(_, claims)| iso(claims.exp)),
        checked_at: Some(iso(now)),
        offline: false,
    };
    Ok((snapshot, verified.map(|(pass, _)| pass)))
}

// ---- HTTP --------------------------------------------------------------------------

fn client_builder(https_only: bool) -> reqwest::ClientBuilder {
    reqwest::Client::builder()
        .https_only(https_only)
        // A redirect would carry the request — and its bearer token — off
        // the configured origin. The API never redirects.
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .timeout(REQUEST_TIMEOUT)
        .user_agent(concat!("CoreTools/", env!("CARGO_PKG_VERSION")))
}

/// The account client: rustls, the bundled Mozilla roots plus the OS trust
/// store (as cloud.rs, audit L11), never following redirects. Plain http
/// only reaches here for a debug build's loopback server.
fn client(base: &Url) -> Result<&'static reqwest::Client, String> {
    static HTTPS: OnceLock<reqwest::Client> = OnceLock::new();
    static LOOPBACK: OnceLock<reqwest::Client> = OnceLock::new();
    let https_only = base.scheme() == "https";
    let cell = if https_only { &HTTPS } else { &LOOPBACK };
    if let Some(client) = cell.get() {
        return Ok(client);
    }
    let built = match client_builder(https_only).build() {
        Ok(client) => client,
        Err(_) => {
            crate::diagnostics::record("account", "OS trust store unusable; bundled roots only");
            client_builder(https_only)
                .tls_built_in_native_certs(false)
                .build()
                .map_err(|_| NETWORK.to_string())?
        }
    };
    Ok(cell.get_or_init(|| built))
}

/// Timeouts, DNS failures, refused connections, TLS errors: all "can't reach".
fn net_error(error: reqwest::Error) -> String {
    crate::diagnostics::record("account", &cloud::error_class(&error));
    NETWORK.into()
}

/// The server's `{"error": "<token>"}` (or its absence) → our token.
fn map_error(status: StatusCode, token: Option<&str>) -> String {
    let mapped = match (status.as_u16(), token) {
        (401, _) => SIGNED_OUT,
        (_, Some("too_many_attempts")) => "account_too_many_attempts",
        (429, _) => "account_rate_limited",
        (_, Some("invalid_email")) => "account_invalid_email",
        (_, Some("invalid_code")) => "account_invalid_code",
        (_, Some("code_expired")) => "account_code_expired",
        (_, Some("plan_unavailable")) => "account_plan_unavailable",
        _ => SERVER,
    };
    if mapped == SERVER {
        crate::diagnostics::record("account", &format!("http {}", status.as_u16()));
    }
    mapped.into()
}

async fn error_from(response: reqwest::Response) -> String {
    let status = response.status();
    let token = cloud::read_capped(response, MAX_SMALL_BODY_BYTES)
        .await
        .ok()
        .and_then(|body| serde_json::from_slice::<ErrorBody>(&body).ok())
        .map(|body| body.error);
    map_error(status, token.as_deref())
}

/// A capped JSON body.
async fn read_json<T: DeserializeOwned>(
    response: reqwest::Response,
    cap: usize,
) -> Result<T, String> {
    match cloud::read_capped(response, cap).await {
        Ok(body) => serde_json::from_slice(&body).map_err(|_| {
            crate::diagnostics::record("account", "unreadable response body");
            BAD_RESPONSE.to_string()
        }),
        Err(BodyError::TooLarge) => {
            crate::diagnostics::record("account", "response body too large");
            Err(BAD_RESPONSE.into())
        }
        Err(BodyError::Network(error)) => Err(net_error(error)),
    }
}

/// One request to a fixed path on the configured origin. Non-2xx answers
/// become error tokens.
async fn send(
    method: Method,
    path: &'static str,
    token: Option<&str>,
    body: Option<Value>,
    timeout: Duration,
) -> Result<reqwest::Response, String> {
    let base = api_base()?;
    let url = base.join(path).map_err(|_| UNAVAILABLE.to_string())?;
    let mut request = client(&base)?
        .request(method, url)
        .timeout(timeout)
        .header(ACCEPT, "application/json");
    if let Some(token) = token {
        request = request.bearer_auth(token);
    }
    if let Some(body) = body {
        request = request.json(&body);
    }
    let response = request.send().await.map_err(net_error)?;
    if response.status().is_success() {
        Ok(response)
    } else {
        Err(error_from(response).await)
    }
}

/// A signed-in request; a 401 means the session ended, so it is forgotten.
async fn send_signed_in(
    method: Method,
    path: &'static str,
    body: Option<Value>,
) -> Result<reqwest::Response, String> {
    api_base()?;
    let session = keychain(load_session).await?.ok_or(SIGNED_OUT)?;
    let result = send(
        method,
        path,
        Some(session.token.as_str()),
        body,
        REQUEST_TIMEOUT,
    )
    .await;
    if matches!(&result, Err(e) if e == SIGNED_OUT) {
        forget(session.token).await;
    }
    result
}

// ---- keychain ------------------------------------------------------------------

/// Every read-modify-write of the entry holds this, so a check finishing
/// after a sign-out can't write the session back.
static KEYCHAIN_LOCK: Mutex<()> = Mutex::new(());

/// Run keychain work on the blocking pool (the OS store can block — Secret
/// Service over D-Bus, a Keychain prompt; audit M7), one operation at a time.
async fn keychain<T, F>(work: F) -> Result<T, String>
where
    T: Send + 'static,
    F: FnOnce() -> Result<T, String> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = KEYCHAIN_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        work()
    })
    .await
    .map_err(|_| KEYCHAIN.to_string())?
}

fn keyring_entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new(KEYRING_SERVICE, KEYRING_USER).map_err(|_| KEYCHAIN.to_string())
}

fn load_session() -> Result<Option<StoredSession>, String> {
    match keyring_entry()?.get_password() {
        Ok(json) => Ok(serde_json::from_str(&json).ok()),
        Err(keyring::Error::NoEntry) => Ok(None),
        Err(_) => Err(KEYCHAIN.into()),
    }
}

fn store_session(session: &StoredSession) -> Result<(), String> {
    let json = serde_json::to_string(session).map_err(|_| KEYCHAIN.to_string())?;
    keyring_entry()?
        .set_password(&json)
        .map_err(|_| KEYCHAIN.to_string())
}

fn delete_session() -> Result<(), String> {
    match keyring_entry()?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(KEYCHAIN.into()),
    }
}

/// Record a check's result — only if the session it used is still the
/// stored one (not signed out or replaced meanwhile).
async fn record_check(token: String, pass: Option<String>, checked_at: Option<String>) {
    let _ = keychain(move || match load_session()? {
        Some(mut session) if session.token == token => {
            session.pass = pass;
            session.checked_at = checked_at;
            store_session(&session)
        }
        _ => Ok(()),
    })
    .await;
}

/// Forget the session if it is still the one that just failed.
async fn forget(token: String) {
    let _ = keychain(move || match load_session()? {
        Some(session) if session.token == token => delete_session(),
        _ => Ok(()),
    })
    .await;
}

/// Tell the server a session is over. Best effort, short.
async fn end_session_on_server(token: String) {
    let _ = send(
        Method::POST,
        PATH_SIGN_OUT,
        Some(token.as_str()),
        Some(json!({})),
        SIGN_OUT_TIMEOUT,
    )
    .await;
}

// ---- the check -----------------------------------------------------------------

/// GET premium-status. When the server can't give a usable answer
/// (unreachable, failing, or a captive portal's page), the stored pass
/// answers instead, marked offline; a pass is server-signed evidence either
/// way. Only an ended session is an error.
async fn check() -> Result<AccountSnapshot, String> {
    api_base()?;
    let session = keychain(load_session).await?.ok_or(SIGNED_OUT)?;
    let key = public_key();
    let answer = match send(
        Method::GET,
        PATH_PREMIUM_STATUS,
        Some(session.token.as_str()),
        None,
        REQUEST_TIMEOUT,
    )
    .await
    {
        Ok(response) => read_json::<PremiumStatusAnswer>(response, MAX_SMALL_BODY_BYTES).await,
        Err(error) => Err(error),
    };
    let interpreted =
        answer.and_then(|answer| interpret(answer, &session.email, key.as_ref(), now_secs()));
    match interpreted {
        Ok((snapshot, pass)) => {
            record_check(session.token, pass, snapshot.checked_at.clone()).await;
            Ok(snapshot)
        }
        Err(error) if error == SIGNED_OUT => {
            forget(session.token).await;
            Err(error)
        }
        Err(_) => Ok(snapshot_from_pass(&session, key.as_ref(), now_secs(), true)),
    }
}

// ---- commands ------------------------------------------------------------------

/// Whether this build knows an account server.
#[tauri::command]
pub fn account_available() -> bool {
    api_base().is_ok()
}

/// The signed-in account from the keychain and its stored pass. Never
/// touches the network.
#[tauri::command]
pub async fn account_status() -> Result<Option<AccountSnapshot>, String> {
    if api_base().is_err() {
        return Ok(None);
    }
    let stored = keychain(load_session).await?;
    let key = public_key();
    Ok(stored.map(|session| snapshot_from_pass(&session, key.as_ref(), now_secs(), false)))
}

/// Ask the server to mail a one-time sign-in code.
#[tauri::command]
pub async fn account_request_code(email: String) -> Result<(), String> {
    let email = normalize_email(&email)?;
    send(
        Method::POST,
        PATH_REQUEST_CODE,
        None,
        Some(json!({ "email": email })),
        REQUEST_TIMEOUT,
    )
    .await?;
    Ok(())
}

/// Exchange the code for a session (kept in the keychain), then check Premium.
#[tauri::command]
pub async fn account_verify_code(email: String, code: String) -> Result<AccountSnapshot, String> {
    let email = normalize_email(&email)?;
    let code = validate_code(&code)?;
    let response = send(
        Method::POST,
        PATH_VERIFY_CODE,
        None,
        Some(json!({ "email": email, "code": code, "client": "desktop" })),
        REQUEST_TIMEOUT,
    )
    .await?;
    let signed_in: SignedIn = read_json(response, MAX_SMALL_BODY_BYTES).await?;
    let token = validate_token(signed_in.token)?;
    // The session is for the address the code was sent to; anything else is
    // not an answer to this request.
    if normalize_email(&signed_in.email).ok().as_deref() != Some(email.as_str()) {
        return Err(BAD_RESPONSE.into());
    }
    let session = StoredSession {
        email,
        token,
        pass: None,
        checked_at: None,
    };
    let replaced = keychain(move || {
        let previous = load_session().ok().flatten();
        store_session(&session)?;
        Ok(previous)
    })
    .await?;
    if let Some(previous) = replaced {
        tauri::async_runtime::spawn(end_session_on_server(previous.token));
    }
    check().await
}

/// The account's Premium status from the server (stored pass when offline).
#[tauri::command]
pub async fn account_check() -> Result<AccountSnapshot, String> {
    check().await
}

/// Forget the session here (always), and end it on the server (best effort).
#[tauri::command]
pub async fn account_sign_out() -> Result<(), String> {
    let stored = keychain(|| {
        let stored = load_session().ok().flatten();
        delete_session()?;
        Ok(stored)
    })
    .await?;
    if let Some(session) = stored {
        if api_base().is_ok() {
            end_session_on_server(session.token).await;
        }
    }
    Ok(())
}

/// Plans, prices and payment details. Public; no session sent.
#[tauri::command]
pub async fn account_plans() -> Result<Value, String> {
    let response = send(Method::GET, PATH_PLANS, None, None, REQUEST_TIMEOUT).await?;
    let catalog: Value = read_json(response, MAX_CATALOG_BYTES).await?;
    if catalog.is_object() {
        Ok(catalog)
    } else {
        Err(BAD_RESPONSE.into())
    }
}

/// Start paying for a plan: the reference and payment details.
#[tauri::command]
pub async fn account_request_payment(plan: String) -> Result<Value, String> {
    let plan = validate_plan(&plan)?;
    let response = send_signed_in(
        Method::POST,
        PATH_PAYMENT_REQUESTS,
        Some(json!({ "plan": plan })),
    )
    .await?;
    let request: Value = read_json(response, MAX_CATALOG_BYTES).await?;
    if request.is_object() {
        Ok(request)
    } else {
        Err(BAD_RESPONSE.into())
    }
}

/// The account's payment history, newest first.
#[tauri::command]
pub async fn account_payments() -> Result<Value, String> {
    let response = send_signed_in(Method::GET, PATH_PAYMENTS, None).await?;
    let mut body: Value = read_json(response, MAX_PAYMENTS_BYTES).await?;
    match body.get_mut("payments").map(Value::take) {
        Some(list @ Value::Array(_)) => Ok(list),
        _ => Err(BAD_RESPONSE.into()),
    }
}

/// Open the account page in the user's browser: a fixed URL on the
/// configured origin, so — unlike `open_external_url` — no confirmation.
#[tauri::command]
pub async fn account_open_portal() -> Result<(), String> {
    let url = api_base()?
        .join(PATH_PORTAL)
        .map_err(|_| UNAVAILABLE.to_string())?;
    cloud::open_browser(url.as_str()).map_err(|_| UNAVAILABLE.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::SystemRandom;
    use ring::signature::{Ed25519KeyPair, KeyPair};

    const NOW: i64 = 1_763_000_000;
    const DAY: i64 = 86_400;

    struct Signer {
        pair: Ed25519KeyPair,
    }

    impl Signer {
        fn new() -> Self {
            let pkcs8 = Ed25519KeyPair::generate_pkcs8(&SystemRandom::new()).unwrap();
            Self {
                pair: Ed25519KeyPair::from_pkcs8(pkcs8.as_ref()).unwrap(),
            }
        }

        fn key(&self) -> [u8; 32] {
            self.pair.public_key().as_ref().try_into().unwrap()
        }

        fn sign_json(&self, claims: &Value) -> String {
            let payload = URL_SAFE_NO_PAD.encode(serde_json::to_vec(claims).unwrap());
            let signature = URL_SAFE_NO_PAD.encode(self.pair.sign(payload.as_bytes()).as_ref());
            format!("{payload}.{signature}")
        }
    }

    fn claims(email: &str, iat: i64, exp: i64) -> Value {
        json!({
            "v": 1,
            "uid": "8d2c0f",
            "email": email,
            "plan": "premium",
            "interval": "lifetime",
            "premiumUntil": null,
            "iat": iat,
            "exp": exp,
        })
    }

    fn session(pass: Option<String>) -> StoredSession {
        StoredSession {
            email: "user@example.com".into(),
            token: "ct_token".into(),
            pass,
            checked_at: Some("2025-11-12T00:00:00Z".into()),
        }
    }

    fn answer(
        premium: bool,
        plan: Plan,
        status: PremiumStatus,
        pass: Option<String>,
    ) -> PremiumStatusAnswer {
        PremiumStatusAnswer {
            email: "user@example.com".into(),
            premium,
            plan,
            status,
            interval: Some(Interval::Lifetime),
            expires_at: None,
            pass,
        }
    }

    // The Windows uninstaller deletes this keychain entry by name
    // (installer/hooks.nsh); keyring stores it as "<user>.<service>".
    #[test]
    fn uninstaller_hook_deletes_this_keychain_entry() {
        let hooks = include_str!("../installer/hooks.nsh");
        let target = format!("w \"{KEYRING_USER}.{KEYRING_SERVICE}\"");
        assert!(
            hooks.contains(&target),
            "installer/hooks.nsh must delete {target}"
        );
    }

    #[test]
    fn accepts_only_an_origin() {
        let base = parse_api_base(Some("https://api.example.workers.dev"), false).unwrap();
        assert_eq!(base.as_str(), "https://api.example.workers.dev/");
        assert_eq!(
            base.join(PATH_PREMIUM_STATUS).unwrap().as_str(),
            "https://api.example.workers.dev/api/user/premium-status"
        );
        assert!(parse_api_base(Some(" https://api.example.com/ "), false).is_ok());
        assert!(parse_api_base(Some("https://api.example.com:8443"), false).is_ok());
        for bad in [
            None,
            Some(""),
            Some("api.example.com"),
            Some("http://api.example.com"),
            Some("https://api.example.com/v1"),
            Some("https://api.example.com/?x=1"),
            Some("https://api.example.com/#x"),
            Some("https://user:pw@api.example.com"),
            Some("file:///etc/passwd"),
        ] {
            assert_eq!(
                parse_api_base(bad, false),
                Err(UNAVAILABLE.into()),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn loopback_http_only_in_debug_builds() {
        assert!(parse_api_base(Some("http://localhost:8787"), true).is_ok());
        assert!(parse_api_base(Some("http://127.0.0.1:8787"), true).is_ok());
        assert!(parse_api_base(Some("http://localhost:8787"), false).is_err());
        assert!(parse_api_base(Some("http://example.com"), true).is_err());
    }

    #[test]
    fn decodes_the_public_key() {
        let signer = Signer::new();
        let encoded = STANDARD.encode(signer.key());
        assert_eq!(decode_public_key(&encoded), Some(signer.key()));
        assert_eq!(decode_public_key("not base64!"), None);
        assert_eq!(decode_public_key(&STANDARD.encode([0u8; 31])), None);
    }

    #[test]
    fn validates_email_code_plan_and_token() {
        assert_eq!(
            normalize_email("  User@Example.COM "),
            Ok("user@example.com".into())
        );
        for bad in [
            "",
            "user",
            "@example.com",
            "user@",
            "a@b@c",
            "us er@example.com",
            "a\u{7}@b.c",
        ] {
            assert!(normalize_email(bad).is_err(), "{bad:?}");
        }
        let long = format!("{}@example.com", "a".repeat(250));
        assert!(normalize_email(&long).is_err());

        assert_eq!(validate_code(" 012345 "), Ok("012345".into()));
        for bad in ["12345", "1234567", "12345a", "１２３４５６", ""] {
            assert!(validate_code(bad).is_err(), "{bad:?}");
        }

        assert_eq!(validate_plan("year"), Ok("year"));
        assert!(validate_plan("team").is_err());

        assert!(validate_token("ct_abc-DEF_123".into()).is_ok());
        assert!(validate_token(String::new()).is_err());
        assert!(validate_token("has space".into()).is_err());
        assert!(validate_token("x\r\nInjected: 1".into()).is_err());
        assert!(validate_token("a".repeat(MAX_TOKEN_LEN + 1)).is_err());
    }

    #[test]
    fn formats_iso_times() {
        assert_eq!(iso(0), "1970-01-01T00:00:00Z");
        assert_eq!(iso(NOW), "2025-11-13T02:13:20Z");
        assert_eq!(iso(951_782_400), "2000-02-29T00:00:00Z");
        assert_eq!(iso(-5), "1970-01-01T00:00:00Z");
    }

    #[test]
    fn keeps_only_timestamp_looking_text() {
        assert_eq!(
            clean_timestamp("2026-11-12T10:00:00.000Z".into()).as_deref(),
            Some("2026-11-12T10:00:00.000Z")
        );
        assert_eq!(clean_timestamp("<script>".into()), None);
        assert_eq!(clean_timestamp("1".repeat(41)), None);
    }

    #[test]
    fn a_valid_pass_verifies() {
        let signer = Signer::new();
        let pass = signer.sign_json(&claims("user@example.com", NOW - DAY, NOW + DAY));
        let verified = verify_pass(&pass, &signer.key(), "user@example.com", NOW).unwrap();
        assert_eq!(verified.plan, Plan::Premium);
        assert_eq!(verified.interval, Some(Interval::Lifetime));
        assert_eq!(verified.exp, NOW + DAY);
    }

    #[test]
    fn email_compare_ignores_case() {
        let signer = Signer::new();
        let pass = signer.sign_json(&claims("User@Example.com", NOW, NOW + DAY));
        assert!(verify_pass(&pass, &signer.key(), "user@example.com", NOW).is_some());
    }

    #[test]
    fn a_tampered_pass_fails() {
        let signer = Signer::new();
        let pass = signer.sign_json(&claims("user@example.com", NOW, NOW + DAY));
        let (_, signature) = pass.split_once('.').unwrap();
        let forged = URL_SAFE_NO_PAD.encode(
            serde_json::to_vec(&claims("user@example.com", NOW, NOW + 3650 * DAY)).unwrap(),
        );
        let tampered = format!("{forged}.{signature}");
        assert!(verify_pass(&tampered, &signer.key(), "user@example.com", NOW).is_none());

        // Signed by someone else's key.
        let other = Signer::new();
        assert!(verify_pass(&pass, &other.key(), "user@example.com", NOW).is_none());
    }

    #[test]
    fn a_pass_for_another_email_fails() {
        let signer = Signer::new();
        let pass = signer.sign_json(&claims("someone@example.com", NOW, NOW + DAY));
        assert!(verify_pass(&pass, &signer.key(), "user@example.com", NOW).is_none());
    }

    #[test]
    fn an_expired_pass_fails() {
        let signer = Signer::new();
        let pass = signer.sign_json(&claims("user@example.com", NOW - 31 * DAY, NOW - 1));
        assert!(verify_pass(&pass, &signer.key(), "user@example.com", NOW).is_none());
        let at_expiry = signer.sign_json(&claims("user@example.com", NOW - DAY, NOW));
        assert!(verify_pass(&at_expiry, &signer.key(), "user@example.com", NOW).is_none());
    }

    #[test]
    fn a_pass_from_the_future_fails() {
        let signer = Signer::new();
        let skewed = signer.sign_json(&claims("user@example.com", NOW + 299, NOW + DAY));
        assert!(verify_pass(&skewed, &signer.key(), "user@example.com", NOW).is_some());
        let future = signer.sign_json(&claims("user@example.com", NOW + 301, NOW + DAY));
        assert!(verify_pass(&future, &signer.key(), "user@example.com", NOW).is_none());
    }

    #[test]
    fn other_versions_and_free_plans_fail() {
        let signer = Signer::new();
        let mut v2 = claims("user@example.com", NOW, NOW + DAY);
        v2["v"] = json!(2);
        assert!(verify_pass(
            &signer.sign_json(&v2),
            &signer.key(),
            "user@example.com",
            NOW
        )
        .is_none());
        let mut free = claims("user@example.com", NOW, NOW + DAY);
        free["plan"] = json!("free");
        assert!(verify_pass(
            &signer.sign_json(&free),
            &signer.key(),
            "user@example.com",
            NOW
        )
        .is_none());
        let mut unknown = claims("user@example.com", NOW, NOW + DAY);
        unknown["plan"] = json!("platinum");
        assert!(verify_pass(
            &signer.sign_json(&unknown),
            &signer.key(),
            "user@example.com",
            NOW
        )
        .is_none());
    }

    #[test]
    fn malformed_passes_fail() {
        let signer = Signer::new();
        let key = signer.key();
        let good = signer.sign_json(&claims("user@example.com", NOW, NOW + DAY));
        let (payload, signature) = good.split_once('.').unwrap();
        // Signed, but not JSON.
        let junk = URL_SAFE_NO_PAD.encode(b"not json");
        let junk_sig = URL_SAFE_NO_PAD.encode(signer.pair.sign(junk.as_bytes()).as_ref());
        for bad in [
            String::new(),
            "no-dot".into(),
            format!("{payload}."),
            format!(".{signature}"),
            format!("{payload}.{signature}.extra"),
            format!("{payload}.!!!"),
            format!("{payload}.{}", &signature[..10]),
            format!("{junk}.{junk_sig}"),
            format!("{}.{signature}", "A".repeat(MAX_PASS_LEN)),
        ] {
            assert!(
                verify_pass(&bad, &key, "user@example.com", NOW).is_none(),
                "{bad:?}"
            );
        }
    }

    #[test]
    fn stored_pass_decides_offline() {
        let signer = Signer::new();
        let key = signer.key();
        let mut until = claims("user@example.com", NOW - DAY, NOW + 10 * DAY);
        until["interval"] = json!("year");
        until["premiumUntil"] = json!(NOW + 20 * DAY);
        let pass = signer.sign_json(&until);

        let snapshot = snapshot_from_pass(&session(Some(pass.clone())), Some(&key), NOW, true);
        assert!(snapshot.premium && snapshot.offline);
        assert_eq!(snapshot.status, PremiumStatus::Active);
        assert_eq!(snapshot.interval, Some(Interval::Year));
        assert_eq!(
            snapshot.valid_until.as_deref(),
            Some(iso(NOW + 10 * DAY).as_str())
        );
        assert_eq!(
            snapshot.expires_at.as_deref(),
            Some(iso(NOW + 20 * DAY).as_str())
        );
        assert_eq!(snapshot.checked_at.as_deref(), Some("2025-11-12T00:00:00Z"));

        // No key in this build, no pass, or a pass past its end: not Premium.
        for (pass, key) in [(Some(pass.clone()), None), (None, Some(&key))] {
            let snapshot = snapshot_from_pass(&session(pass), key, NOW, false);
            assert!(!snapshot.premium);
            assert_eq!(
                (snapshot.plan, snapshot.status),
                (Plan::Free, PremiumStatus::None)
            );
            assert_eq!(snapshot.valid_until, None);
        }
        let later = snapshot_from_pass(&session(Some(pass)), Some(&key), NOW + 11 * DAY, false);
        assert!(!later.premium);
    }

    #[test]
    fn snapshot_serializes_like_the_typescript_type() {
        let snapshot = snapshot_from_pass(&session(None), None, NOW, true);
        let json = serde_json::to_value(&snapshot).unwrap();
        assert_eq!(
            json,
            json!({
                "email": "user@example.com",
                "premium": false,
                "plan": "free",
                "status": "none",
                "interval": null,
                "expiresAt": null,
                "validUntil": null,
                "checkedAt": "2025-11-12T00:00:00Z",
                "offline": true,
            })
        );
    }

    #[test]
    fn server_answer_is_trusted_and_its_pass_kept_when_it_verifies() {
        let signer = Signer::new();
        let key = signer.key();
        let pass = signer.sign_json(&claims("user@example.com", NOW, NOW + 30 * DAY));
        let (snapshot, kept) = interpret(
            answer(
                true,
                Plan::Premium,
                PremiumStatus::Active,
                Some(pass.clone()),
            ),
            "user@example.com",
            Some(&key),
            NOW,
        )
        .unwrap();
        assert!(snapshot.premium && !snapshot.offline);
        assert_eq!(kept, Some(pass));
        assert_eq!(
            snapshot.valid_until.as_deref(),
            Some(iso(NOW + 30 * DAY).as_str())
        );
        assert_eq!(snapshot.checked_at.as_deref(), Some(iso(NOW).as_str()));

        // Premium by the server's word, but a pass that doesn't verify isn't kept.
        let other = Signer::new();
        let foreign = other.sign_json(&claims("user@example.com", NOW, NOW + 30 * DAY));
        let (snapshot, kept) = interpret(
            answer(true, Plan::Premium, PremiumStatus::Active, Some(foreign)),
            "user@example.com",
            Some(&key),
            NOW,
        )
        .unwrap();
        assert!(snapshot.premium);
        assert_eq!((kept, snapshot.valid_until), (None, None));
    }

    #[test]
    fn not_premium_reads_as_free_and_drops_the_pass() {
        let signer = Signer::new();
        let pass = signer.sign_json(&claims("user@example.com", NOW, NOW + DAY));
        let (snapshot, kept) = interpret(
            answer(false, Plan::Premium, PremiumStatus::Revoked, Some(pass)),
            "user@example.com",
            Some(&signer.key()),
            NOW,
        )
        .unwrap();
        assert!(!snapshot.premium);
        assert_eq!(
            (snapshot.plan, snapshot.status),
            (Plan::Free, PremiumStatus::Revoked)
        );
        assert_eq!(kept, None);
    }

    #[test]
    fn inconsistent_answers_are_refused() {
        for (premium, plan, status) in [
            (true, Plan::Free, PremiumStatus::Active),
            (true, Plan::Premium, PremiumStatus::Revoked),
            (true, Plan::Premium, PremiumStatus::None),
        ] {
            let result = interpret(
                answer(premium, plan, status, None),
                "user@example.com",
                None,
                NOW,
            );
            assert_eq!(result.unwrap_err(), BAD_RESPONSE);
        }
        let mut elsewhere = answer(false, Plan::Free, PremiumStatus::None, None);
        elsewhere.email = "other@example.com".into();
        assert_eq!(
            interpret(elsewhere, "user@example.com", None, NOW).unwrap_err(),
            BAD_RESPONSE
        );
    }

    #[test]
    fn parses_the_documented_status_answer() {
        let body = r#"{"email":"user@example.com","premium":true,"plan":"premium","status":"active",
            "interval":"lifetime","expiresAt":null,"purchaseDate":"2026-11-12T10:00:00.000Z","pass":"a.b"}"#;
        let parsed: PremiumStatusAnswer = serde_json::from_str(body).unwrap();
        assert!(parsed.premium);
        assert_eq!(parsed.pass.as_deref(), Some("a.b"));
        let free = r#"{"email":"u@e.com","premium":false,"plan":"free","status":"expired","interval":"year"}"#;
        assert!(serde_json::from_str::<PremiumStatusAnswer>(free).is_ok());
        let unknown = r#"{"email":"u@e.com","premium":false,"plan":"gold","status":"none"}"#;
        assert!(serde_json::from_str::<PremiumStatusAnswer>(unknown).is_err());
    }

    #[test]
    fn maps_server_errors_to_tokens() {
        let cases = [
            (400, Some("invalid_email"), "account_invalid_email"),
            (400, Some("invalid_code"), "account_invalid_code"),
            (400, Some("code_expired"), "account_code_expired"),
            (400, Some("plan_unavailable"), "account_plan_unavailable"),
            (429, Some("too_many_attempts"), "account_too_many_attempts"),
            (429, Some("rate_limited"), "account_rate_limited"),
            (429, None, "account_rate_limited"),
            (401, Some("unauthorized"), "account_signed_out"),
            (401, None, "account_signed_out"),
            (403, Some("forbidden"), "account_server"),
            (500, None, "account_server"),
            (503, Some("email_unavailable"), "account_server"),
            (302, None, "account_server"),
        ];
        for (status, token, expected) in cases {
            let status = StatusCode::from_u16(status).unwrap();
            assert_eq!(map_error(status, token), expected, "{status} {token:?}");
        }
    }

    #[test]
    fn stored_session_round_trips_in_the_documented_shape() {
        let stored = StoredSession {
            email: "user@example.com".into(),
            token: "ct_x".into(),
            pass: Some("p.s".into()),
            checked_at: Some("2026-11-12T00:00:00Z".into()),
        };
        let json = serde_json::to_value(&stored).unwrap();
        assert_eq!(
            json,
            json!({"email": "user@example.com", "token": "ct_x", "pass": "p.s", "checkedAt": "2026-11-12T00:00:00Z"})
        );
        let bare: StoredSession = serde_json::from_str(r#"{"email":"a@b.c","token":"t"}"#).unwrap();
        assert_eq!((bare.pass, bare.checked_at), (None, None));
    }
}
