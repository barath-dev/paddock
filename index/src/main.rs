//! Paddock's global AI index: where a year with Claude Code and Codex sits among everyone who
//! chose to join from Paddock, and a leaderboard of those who chose to be shown by their
//! GitHub name.
//!
//! It keeps only totals (tokens, days, streak, busiest hour, conversations, prompts, projects,
//! commits, the top model), never prompts, project names or folders. Each computer is a random
//! id with a secret only it knows. GitHub is asked once, to confirm a name, and its sign-in is
//! never kept. No IP address is stored: the limit on requests lives in memory only.
//!
//!   GET  /health            ok
//!   GET  /v1/index?year=&by=&limit=   how many joined, the middle of each measure, the
//!                           leaderboard (by tokens, days, streak or claudeCommits; at most 100)
//!   POST /v1/me             a computer's year in; its place out
//!   POST /v1/me/delete      everything that computer sent, gone
//!   GET  /auth/github       signing in with GitHub on the web, for Paddock (see auth.rs)
//!   GET  /auth/callback     GitHub's way back
//!   POST /auth/redeem       the key, once, for the Paddock that started it
//!   POST /auth/refresh      a new key for one made that way
//!
//! Settings come from the environment: DATABASE_URL, PORT (8080), ALLOW_ORIGIN
//! (https://paddockcli.com, for the homepage's leaderboard), GITHUB_API (https://api.github.com),
//! and for signing in: GITHUB_CLIENT_SECRET (none: web sign-in is off), GITHUB_CLIENT_ID
//! (Paddock's GitHub App), PUBLIC_URL (https://api.paddockcli.com), GITHUB_WEB (https://github.com).

mod auth;
mod check;
mod store;

use std::collections::HashMap;
use std::io::Read;
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};
use tiny_http::{Header, Method, Request, Response, Server};

use auth::{Auth, Out};
use check::{Owner, Submission};
use store::{Refused, Store};

const MAX_BODY: usize = 16 * 1024;
const WORKERS: usize = 2;
/// Per address, per minute.
const READS_PER_MINUTE: u32 = 60;
const WRITES_PER_MINUTE: u32 = 6;
const GITHUB_TIMEOUT: Duration = Duration::from_secs(10);

struct Config {
    port: u16,
    database_url: String,
    allow_origin: String,
    github_api: String,
}

impl Config {
    fn from_env() -> Config {
        let var = |name: &str, default: &str| std::env::var(name).unwrap_or_else(|_| default.to_string());
        Config {
            port: var("PORT", "8080").parse().expect("PORT is a number"),
            database_url: std::env::var("DATABASE_URL").expect("DATABASE_URL is set"),
            allow_origin: var("ALLOW_ORIGIN", "https://paddockcli.com"),
            github_api: var("GITHUB_API", "https://api.github.com").trim_end_matches('/').to_string(),
        }
    }
}

struct App {
    config: Config,
    auth: Auth,
    store: Mutex<Option<Store>>,
    /// Requests this minute, by address: (minute, reads, writes).
    seen: Mutex<HashMap<String, (u64, u32, u32)>>,
}

fn log(line: &str) {
    let secs = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
    eprintln!("{secs} {line}");
}

fn main() {
    // `paddock-index health`: for the container's health check, which has no curl to ask with.
    if std::env::args().nth(1).as_deref() == Some("health") {
        std::process::exit(health());
    }
    let var = |name: &str, default: &str| std::env::var(name).unwrap_or_else(|_| default.to_string());
    let auth = Auth::new(
        var("GITHUB_CLIENT_ID", "Iv23li2utAKPiOEALNi0"),
        std::env::var("GITHUB_CLIENT_SECRET").ok(),
        var("PUBLIC_URL", "https://api.paddockcli.com"),
        var("GITHUB_WEB", "https://github.com"),
    );
    let app = Arc::new(App { config: Config::from_env(), auth, store: Mutex::new(None), seen: Mutex::new(HashMap::new()) });
    // The database may still be starting: wait for it rather than give up.
    loop {
        match Store::connect(&app.config.database_url) {
            Ok(store) => {
                *app.store.lock().unwrap() = Some(store);
                break;
            }
            Err(e) => {
                log(&format!("database not ready: {e}"));
                thread::sleep(Duration::from_secs(5));
            }
        }
    }
    let server = Arc::new(Server::http(("0.0.0.0", app.config.port)).expect("the port is free"));
    log(&format!("paddock-index {} listening on {}", env!("CARGO_PKG_VERSION"), app.config.port));
    // Once a day: entries not sent again in two years go.
    let sweeper = Arc::clone(&app);
    thread::spawn(move || loop {
        if let Ok(n) = with_store(&sweeper, Store::sweep) {
            if n > 0 {
                log(&format!("swept {n} old entries"));
            }
        }
        thread::sleep(Duration::from_secs(24 * 3600));
    });
    let workers: Vec<_> = (0..WORKERS)
        .map(|_| {
            let (server, app) = (Arc::clone(&server), Arc::clone(&app));
            thread::spawn(move || {
                for request in server.incoming_requests() {
                    handle(&app, request);
                }
            })
        })
        .collect();
    for worker in workers {
        let _ = worker.join();
    }
}

fn health() -> i32 {
    use std::io::Write;
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8080);
    let Ok(mut stream) = std::net::TcpStream::connect(("127.0.0.1", port)) else { return 1 };
    let _ = stream.set_read_timeout(Some(Duration::from_secs(3)));
    let _ = stream.write_all(b"GET /health HTTP/1.0\r\nX-Forwarded-For: health\r\n\r\n");
    let mut head = [0u8; 12];
    match stream.read_exact(&mut head) {
        Ok(()) if head.ends_with(b" 200") => 0,
        _ => 1,
    }
}

/// One connection, shared; made again if it was lost. A request that fails because the
/// connection had just gone (Postgres restarted, say) is tried once more on a new one: every
/// caller is safe to repeat (reads, a delete, and a submit that is one upserting transaction).
fn with_store<T>(app: &App, mut f: impl FnMut(&mut Store) -> Result<T, Refused>) -> Result<T, Refused> {
    let mut guard = app.store.lock().unwrap_or_else(|p| p.into_inner());
    let connect = || Store::connect(&app.config.database_url).map_err(|e| Refused::Failed(e.to_string()));
    if guard.as_ref().is_none_or(Store::is_closed) {
        *guard = Some(connect()?);
    }
    let first = f(guard.as_mut().expect("connected"));
    if first.is_err() && guard.as_ref().is_some_and(Store::is_closed) {
        *guard = Some(connect()?);
        return f(guard.as_mut().expect("connected"));
    }
    first
}

type Reply = (u16, Value);

fn handle(app: &App, mut request: Request) {
    let started = Instant::now();
    let method = request.method().clone();
    let url = request.url().to_string();
    let (path, query) = url.split_once('?').unwrap_or((&url, ""));
    let path = path.to_string();
    // Caddy puts the caller's own address here, replacing whatever the caller sent.
    let address = request
        .headers()
        .iter()
        .find(|h| h.field.equiv("X-Forwarded-For"))
        .map(|h| h.value.as_str().split(',').next().unwrap_or("").trim().to_string())
        .unwrap_or_else(|| request.remote_addr().map(|a| a.ip().to_string()).unwrap_or_default());

    // Signing in with GitHub: redirects and pages for the browser, not only JSON.
    let signing_in = matches!(
        (&method, path.as_str()),
        (Method::Get, "/auth/github") | (Method::Get, "/auth/callback") | (Method::Post, "/auth/redeem") | (Method::Post, "/auth/refresh")
    );
    if signing_in {
        let out = if !allowed(app, &address, method == Method::Post) {
            Out::Json(429, json!({ "error": "Too many requests from here. Try again in a minute." }))
        } else {
            match path.as_str() {
                "/auth/github" => app.auth.start(query),
                "/auth/callback" => app.auth.callback(query),
                _ => match read_json::<Value>(&mut request) {
                    Ok(body) if path == "/auth/redeem" => app.auth.redeem(&body),
                    Ok(body) => app.auth.refresh(&body),
                    Err((status, why)) => Out::Json(status, why),
                },
            }
        };
        let (status, kind, text, location) = match out {
            Out::Redirect(to) => (302, "text/plain", String::new(), Some(to)),
            Out::Page(status, html) => (status, "text/html; charset=utf-8", html, None),
            Out::Json(status, value) => (status, "application/json", value.to_string(), None),
        };
        let mut response = Response::from_string(text).with_status_code(status);
        let mut headers = vec![("Content-Type", kind.to_string()), ("Cache-Control", "no-store".into()), ("X-Content-Type-Options", "nosniff".into()), ("Referrer-Policy", "no-referrer".into())];
        if let Some(to) = location {
            headers.push(("Location", to));
        }
        for (k, v) in headers {
            if let Ok(h) = Header::from_bytes(k.as_bytes(), v.as_bytes()) {
                response.add_header(h);
            }
        }
        let _ = request.respond(response);
        // The path and the status only: never the query, which holds codes and states.
        log(&format!("{method} {path} {status} {}ms", started.elapsed().as_millis()));
        return;
    }

    let (status, body) = if method == Method::Options {
        (204, Value::Null)
    } else if !allowed(app, &address, method == Method::Post) {
        (429, json!({ "error": "Too many requests from here. Try again in a minute." }))
    } else {
        match (&method, path.as_str()) {
            (Method::Get, "/health") => (200, json!({ "ok": true })),
            (Method::Get, "/v1/index") => {
                let year = auth::param(query, "year").and_then(|y| y.parse().ok()).unwrap_or_else(this_year);
                let by = auth::param(query, "by").unwrap_or("tokens");
                let limit = auth::param(query, "limit").and_then(|l| l.parse().ok()).unwrap_or(store::LEADERBOARD_MAX);
                if store::MEASURES.iter().any(|(name, _)| *name == by) {
                    answer(with_store(app, |s| s.index(year, by, limit)))
                } else {
                    (400, json!({ "error": "by is one of tokens, days, streak and claudeCommits." }))
                }
            }
            (Method::Post, "/v1/me") => match read_json::<Submission>(&mut request) {
                Ok(submission) => submit(app, submission),
                Err(reply) => reply,
            },
            (Method::Post, "/v1/me/delete") => match read_json::<Owner>(&mut request) {
                Ok(owner) if check::is_id(&owner.id) && check::is_secret(&owner.secret) => {
                    answer(with_store(app, |s| s.delete(&owner)).map(|n| json!({ "deleted": n })))
                }
                Ok(_) => (400, json!({ "error": "The id or the secret is not in the expected form." })),
                Err(reply) => reply,
            },
            _ => (404, json!({ "error": "Not found." })),
        }
    };
    let text = if body.is_null() { String::new() } else { body.to_string() };
    let mut response = Response::from_string(text).with_status_code(status);
    let headers = [
        ("Content-Type", "application/json"),
        ("Access-Control-Allow-Origin", app.config.allow_origin.as_str()),
        ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
        ("Access-Control-Allow-Headers", "Content-Type"),
        ("Cache-Control", if path == "/v1/index" { "public, max-age=60" } else { "no-store" }),
        ("X-Content-Type-Options", "nosniff"),
    ];
    for (k, v) in headers {
        if let Ok(h) = Header::from_bytes(k.as_bytes(), v.as_bytes()) {
            response.add_header(h);
        }
    }
    let _ = request.respond(response);
    // Method, path, status and time only: never the address or what was sent.
    log(&format!("{method} {path} {status} {}ms", started.elapsed().as_millis()));
}

fn this_year() -> i32 {
    let days = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() / 86400).unwrap_or(0) as i64;
    // Civil year from days since 1970 (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    (yoe + era * 400 + i64::from(month <= 2)) as i32
}

fn allowed(app: &App, address: &str, write: bool) -> bool {
    let minute = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() / 60).unwrap_or(0);
    let mut seen = app.seen.lock().unwrap_or_else(|p| p.into_inner());
    // Last minute's counts go, so the map never grows past one minute of callers.
    seen.retain(|_, (m, ..)| *m == minute);
    let entry = seen.entry(address.to_string()).or_insert((minute, 0, 0));
    if write {
        entry.2 += 1;
        entry.2 <= WRITES_PER_MINUTE
    } else {
        entry.1 += 1;
        entry.1 <= READS_PER_MINUTE
    }
}

fn read_json<T: serde::de::DeserializeOwned>(request: &mut Request) -> Result<T, Reply> {
    let mut body = Vec::new();
    let read = request.as_reader().take(MAX_BODY as u64 + 1).read_to_end(&mut body);
    if read.is_err() || body.len() > MAX_BODY {
        return Err((413, json!({ "error": "Too large." })));
    }
    serde_json::from_slice(&body).map_err(|e| (400, json!({ "error": format!("Not understood: {e}") })))
}

fn answer(result: Result<Value, Refused>) -> Reply {
    match result {
        Ok(value) => (200, value),
        Err(Refused::NotYours) => (403, json!({ "error": "That entry was made by another computer." })),
        Err(Refused::Failed(e)) => {
            log(&format!("database: {e}"));
            (500, json!({ "error": "The index could not be read or written. Try again later." }))
        }
    }
}

fn submit(app: &App, submission: Submission) -> Reply {
    if let Err(why) = check::validate(&submission, this_year()) {
        return (400, json!({ "error": why }));
    }
    let github = match (submission.show, submission.github.as_deref()) {
        (true, Some(key)) => match github_user(&app.config.github_api, key) {
            Ok(user) => Some(user),
            Err(why) => return (400, json!({ "error": why })),
        },
        _ => None,
    };
    answer(with_store(app, |s| s.submit(&submission, github.clone())))
}

/// Who a GitHub sign-in belongs to. The sign-in is used for this one question and dropped.
fn github_user(api: &str, key: &str) -> Result<(i64, String), String> {
    let response = ureq::get(&format!("{api}/user"))
        .set("Authorization", &format!("Bearer {key}"))
        .set("Accept", "application/vnd.github+json")
        .set("User-Agent", concat!("paddock-index/", env!("CARGO_PKG_VERSION")))
        .timeout(GITHUB_TIMEOUT)
        .call()
        .map_err(|e| match e {
            ureq::Error::Status(401, _) => "GitHub did not accept the sign-in. Connect GitHub again in Paddock.".to_string(),
            other => format!("GitHub could not be asked to confirm the name: {other}"),
        })?;
    let user: Value = response.into_json().map_err(|e| format!("GitHub's answer was not understood: {e}"))?;
    match (user["id"].as_i64(), user["login"].as_str()) {
        (Some(id), Some(login)) if !login.is_empty() && login.len() <= 39 => Ok((id, login.to_string())),
        _ => Err("GitHub's answer had no name in it.".into()),
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn knows_the_year() {
        let year = super::this_year();
        assert!((2025..2100).contains(&year), "{year}");
    }
}
