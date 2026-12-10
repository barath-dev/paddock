//! Signing in with GitHub on the web, for Paddock on people's own computers.
//!
//! GitHub's web sign-in needs the app's client secret to turn a code into a key, and a secret
//! cannot be kept inside a program everyone downloads, so this server keeps it and does that
//! one step. Paddock opens /auth/github with a random state of its own and its port; this sends
//! the browser to GitHub (with PKCE), GitHub sends it back to /auth/callback, this turns the
//! code into a key, and sends the browser on to Paddock on the person's computer with a one-time
//! ticket. Paddock redeems the ticket here, over HTTPS, for the key. Renewing a key made this
//! way also needs the secret: /auth/refresh.
//!
//! Nothing here is written down. Sign-ins in progress and tickets live in memory for minutes,
//! and the key passes through on its way to Paddock without being kept.

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const PENDING_FOR: Duration = Duration::from_secs(10 * 60);
const TICKET_FOR: Duration = Duration::from_secs(2 * 60);
/// No more sign-ins in progress than this at once.
const PENDING_MAX: usize = 1000;
const GITHUB_TIMEOUT: Duration = Duration::from_secs(15);

pub enum Out {
    Redirect(String),
    Page(u16, String),
    Json(u16, Value),
}

struct Pending {
    local_state: String,
    port: u16,
    verifier: String,
    at: Instant,
}

struct Ticket {
    local_state: String,
    key: Value,
    at: Instant,
}

pub struct Auth {
    client_id: String,
    client_secret: Option<String>,
    public_url: String,
    github_web: String,
    pending: Mutex<HashMap<String, Pending>>,
    tickets: Mutex<HashMap<String, Ticket>>,
}

/// Random bytes as URL-safe base64, unpadded.
fn random(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).expect("a random source");
    base64url(&buf)
}

fn base64url(bytes: &[u8]) -> String {
    const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..=chunk.len() {
            out.push(A[(n >> (18 - 6 * i)) as usize & 63] as char);
        }
    }
    out
}

fn encode(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

pub fn param<'a>(query: &'a str, name: &str) -> Option<&'a str> {
    query.split('&').find_map(|pair| pair.strip_prefix(name)?.strip_prefix('='))
}

/// What Paddock and GitHub put in a state: URL-safe letters only, so nothing needs escaping.
fn is_state(state: &str) -> bool {
    (32..=128).contains(&state.len()) && state.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A short page for the browser, when there is no Paddock to send it back to.
fn page(status: u16, title: &str, text: &str) -> Out {
    Out::Page(
        status,
        format!(
            "<!doctype html><meta charset=utf-8><meta name=viewport content=\"width=device-width\"><title>{title}</title>\
             <body style=\"font:17px/1.5 system-ui,sans-serif;max-width:34em;margin:12vh auto;padding:0 20px;color:#16202b\">\
             <h1 style=\"font-size:26px\">{title}</h1><p>{text}</p></body>"
        ),
    )
}

impl Auth {
    pub fn new(client_id: String, client_secret: Option<String>, public_url: String, github_web: String) -> Auth {
        Auth {
            client_id,
            client_secret: client_secret.filter(|s| !s.trim().is_empty()),
            public_url: public_url.trim_end_matches('/').to_string(),
            github_web: github_web.trim_end_matches('/').to_string(),
            pending: Mutex::new(HashMap::new()),
            tickets: Mutex::new(HashMap::new()),
        }
    }

    fn callback_url(&self) -> String {
        format!("{}/auth/callback", self.public_url)
    }

    /// GET /auth/github?state=<Paddock's>&port=<Paddock's port>: on to GitHub.
    pub fn start(&self, query: &str) -> Out {
        if self.client_secret.is_none() {
            return page(503, "Not set up yet", "Signing in with GitHub isn’t set up on this server yet. In Paddock, use a code instead.");
        }
        let (Some(local_state), Some(port)) = (param(query, "state"), param(query, "port").and_then(|p| p.parse::<u16>().ok())) else {
            return page(400, "Start in Paddock", "Open Settings › Accounts in Paddock and choose Sign in with GitHub.");
        };
        if !is_state(local_state) || port < 1024 {
            return page(400, "Start in Paddock", "Open Settings › Accounts in Paddock and choose Sign in with GitHub.");
        }
        let state = random(32);
        let verifier = random(48);
        let challenge = base64url(&Sha256::digest(verifier.as_bytes()));
        {
            let mut pending = self.pending.lock().unwrap_or_else(|p| p.into_inner());
            pending.retain(|_, p| p.at.elapsed() < PENDING_FOR);
            if pending.len() >= PENDING_MAX {
                return page(503, "Busy", "Too many sign-ins at once. Try again in a minute.");
            }
            pending.insert(state.clone(), Pending { local_state: local_state.to_string(), port, verifier, at: Instant::now() });
        }
        Out::Redirect(format!(
            "{}/login/oauth/authorize?client_id={}&redirect_uri={}&state={state}&code_challenge={challenge}&code_challenge_method=S256",
            self.github_web,
            encode(&self.client_id),
            encode(&self.callback_url()),
        ))
    }

    /// GET /auth/callback?code=&state=: the code into a key, then back to Paddock with a ticket.
    pub fn callback(&self, query: &str) -> Out {
        let Some(found) = param(query, "state").and_then(|s| self.pending.lock().unwrap_or_else(|p| p.into_inner()).remove(s)) else {
            return page(400, "This sign-in has expired", "Go back to Paddock and choose Sign in with GitHub again.");
        };
        let back = |what: &str| Out::Redirect(format!("http://127.0.0.1:{}/github/signed-in?state={}&error={what}", found.port, found.local_state));
        if found.at.elapsed() >= PENDING_FOR {
            return back("expired");
        }
        let Some(code) = param(query, "code").filter(|c| !c.is_empty() && c.len() <= 256 && c.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')) else {
            // Cancelled on GitHub (error=access_denied), or nothing usable came back.
            return back(if param(query, "error") == Some("access_denied") { "denied" } else { "failed" });
        };
        let secret = self.client_secret.as_deref().unwrap_or_default();
        let answer = ureq::post(&format!("{}/login/oauth/access_token", self.github_web))
            .set("Accept", "application/json")
            .set("User-Agent", concat!("paddock-index/", env!("CARGO_PKG_VERSION")))
            .timeout(GITHUB_TIMEOUT)
            .send_form(&[
                ("client_id", self.client_id.as_str()),
                ("client_secret", secret),
                ("code", code),
                ("redirect_uri", &self.callback_url()),
                ("code_verifier", &found.verifier),
            ])
            .ok()
            .and_then(|r| r.into_json::<Value>().ok());
        let Some(key) = answer.filter(|a| a.get("access_token").and_then(Value::as_str).is_some()) else {
            return back("failed");
        };
        let ticket = random(32);
        let mut tickets = self.tickets.lock().unwrap_or_else(|p| p.into_inner());
        tickets.retain(|_, t| t.at.elapsed() < TICKET_FOR);
        tickets.insert(ticket.clone(), Ticket { local_state: found.local_state.clone(), key: kept(&key), at: Instant::now() });
        Out::Redirect(format!("http://127.0.0.1:{}/github/signed-in?state={}&ticket={ticket}", found.port, found.local_state))
    }

    /// POST /auth/redeem {ticket, state}: the key, once, to the Paddock that started the sign-in.
    pub fn redeem(&self, body: &Value) -> Out {
        let (Some(ticket), Some(state)) = (body.get("ticket").and_then(Value::as_str), body.get("state").and_then(Value::as_str)) else {
            return Out::Json(400, json!({ "error": "Send the ticket and the state." }));
        };
        let found = self.tickets.lock().unwrap_or_else(|p| p.into_inner()).remove(ticket);
        match found {
            Some(t) if t.local_state == state && t.at.elapsed() < TICKET_FOR => Out::Json(200, t.key),
            _ => Out::Json(400, json!({ "error": "This sign-in has expired or was already used. Sign in again." })),
        }
    }

    /// POST /auth/refresh {refreshToken}: a new key for one made by signing in on the web.
    pub fn refresh(&self, body: &Value) -> Out {
        let Some(secret) = self.client_secret.as_deref() else {
            return Out::Json(503, json!({ "error": "Signing in with GitHub isn’t set up on this server." }));
        };
        let Some(refresh) = body.get("refreshToken").and_then(Value::as_str).filter(|r| !r.is_empty() && r.len() <= 512) else {
            return Out::Json(400, json!({ "error": "Send the refresh token." }));
        };
        let answer = ureq::post(&format!("{}/login/oauth/access_token", self.github_web))
            .set("Accept", "application/json")
            .set("User-Agent", concat!("paddock-index/", env!("CARGO_PKG_VERSION")))
            .timeout(GITHUB_TIMEOUT)
            .send_form(&[("client_id", self.client_id.as_str()), ("client_secret", secret), ("grant_type", "refresh_token"), ("refresh_token", refresh)])
            .ok()
            .and_then(|r| r.into_json::<Value>().ok());
        match answer {
            Some(a) if a.get("access_token").and_then(Value::as_str).is_some() => Out::Json(200, kept(&a)),
            // GitHub's own answer, like bad_refresh_token, so Paddock knows to sign in again.
            Some(a) => Out::Json(400, json!({ "error": a.get("error").and_then(Value::as_str).unwrap_or("GitHub did not renew the key.") })),
            None => Out::Json(502, json!({ "error": "GitHub could not be reached." })),
        }
    }
}

/// GitHub's answer, cut to what Paddock reads (the same fields its own sign-in gets).
fn kept(answer: &Value) -> Value {
    let field = |name: &str| answer.get(name).cloned().unwrap_or(Value::Null);
    json!({
        "access_token": field("access_token"),
        "expires_in": field("expires_in"),
        "refresh_token": field("refresh_token"),
        "refresh_token_expires_in": field("refresh_token_expires_in"),
        "token_type": field("token_type"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64url_as_pkce_wants_it() {
        // RFC 7636's example verifier and challenge.
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        assert_eq!(base64url(&Sha256::digest(verifier.as_bytes())), "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
        assert_eq!(base64url(b"f"), "Zg");
        assert_eq!(base64url(b"fo"), "Zm8");
        assert_eq!(base64url(b"foo"), "Zm9v");
        assert_eq!(random(32).len(), 43);
    }

    #[test]
    fn starts_only_from_paddock() {
        let auth = Auth::new("Iv1".into(), Some("s".into()), "https://api.example".into(), "https://github.example".into());
        let state = "a".repeat(43);
        match auth.start(&format!("state={state}&port=4777")) {
            Out::Redirect(to) => {
                assert!(to.starts_with("https://github.example/login/oauth/authorize?client_id=Iv1&redirect_uri=https%3A%2F%2Fapi.example%2Fauth%2Fcallback&state="), "{to}");
                assert!(to.ends_with("&code_challenge_method=S256") && to.contains("&code_challenge="), "{to}");
            }
            _ => panic!("a redirect to GitHub"),
        }
        assert!(matches!(auth.start("state=<script>&port=4777"), Out::Page(400, _)));
        assert!(matches!(auth.start(&format!("state={state}&port=80")), Out::Page(400, _)));
        let unset = Auth::new("Iv1".into(), None, "https://api.example".into(), "https://github.example".into());
        assert!(matches!(unset.start(&format!("state={state}&port=4777")), Out::Page(503, _)));
        assert!(matches!(auth.callback("state=unknown&code=x"), Out::Page(400, _)), "a callback nobody started");
        assert!(matches!(auth.redeem(&json!({ "ticket": "nope", "state": state })), Out::Json(400, _)));
    }
}
