//! The index server end to end: the real program against a real PostgreSQL, with a stand-in
//! for GitHub. Needs PADDOCK_INDEX_TEST_DB, a connection string for an empty database it may
//! drop the table in; without it the test says so and passes. CI starts PostgreSQL for it.

use std::io::Read;
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde_json::{json, Value};

const PORT: u16 = 47881;
const GITHUB_PORT: u16 = 47882;

struct Running(Child);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
    }
}

/// GitHub's /user, for two made-up people; any other sign-in is refused.
fn github() {
    let server = tiny_http::Server::http(("127.0.0.1", GITHUB_PORT)).unwrap();
    thread::spawn(move || {
        for request in server.incoming_requests() {
            let key = request.headers().iter().find(|h| h.field.equiv("Authorization")).map(|h| h.value.to_string()).unwrap_or_default();
            let (status, body) = match key.as_str() {
                "Bearer octo-key" => (200, json!({ "id": 42, "login": "octo" })),
                "Bearer mona-key" => (200, json!({ "id": 7, "login": "mona" })),
                _ => (401, json!({ "message": "Bad credentials" })),
            };
            let _ = request.respond(tiny_http::Response::from_string(body.to_string()).with_status_code(status));
        }
    });
}

fn call(method: &str, path: &str, from: &str, body: Option<Value>) -> (u16, Value) {
    let url = match path.strip_prefix(':') {
        Some(rest) => format!("http://127.0.0.1:{rest}"),
        None => format!("http://127.0.0.1:{PORT}{path}"),
    };
    let request = ureq::request(method, &url).set("X-Forwarded-For", from).timeout(Duration::from_secs(10));
    let result = match body {
        Some(b) => request.send_string(&b.to_string()),
        None => request.call(),
    };
    let response = match result {
        Ok(r) => r,
        Err(ureq::Error::Status(_, r)) => r,
        Err(e) => panic!("{method} {path}: {e}"),
    };
    let status = response.status();
    let mut text = String::new();
    response.into_reader().read_to_string(&mut text).unwrap();
    (status, serde_json::from_str(&text).unwrap_or(Value::Null))
}

fn year(id: &str, secret_char: char, tokens: i64, show: Option<&str>) -> Value {
    json!({
        "id": id, "secret": secret_char.to_string().repeat(64), "year": 2026, "version": "test",
        "figures": { "tokens": tokens, "fresh": tokens / 50, "output": tokens / 300, "days": 120, "streak": 23, "peakHour": 17,
            "conversations": 112, "prompts": 1566, "projects": 33, "commits": 954, "claudeCommits": 765, "topModel": "claude-opus-5-5" },
        "show": show.is_some(), "github": show,
    })
}

#[test]
fn joins_places_shows_and_forgets() {
    let Ok(db) = std::env::var("PADDOCK_INDEX_TEST_DB") else {
        eprintln!("PADDOCK_INDEX_TEST_DB is not set: skipping the server test.");
        return;
    };
    let mut admin = postgres::Client::connect(&db, postgres::NoTls).expect("the test database");
    admin.batch_execute("drop table if exists people").unwrap();
    github();
    let _server = Running(
        Command::new(env!("CARGO_BIN_EXE_paddock-index"))
            .env("DATABASE_URL", &db)
            .env("PORT", PORT.to_string())
            .env("GITHUB_API", format!("http://127.0.0.1:{GITHUB_PORT}"))
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let start = Instant::now();
    while TcpStream::connect(("127.0.0.1", PORT)).is_err() {
        assert!(start.elapsed() < Duration::from_secs(20), "the server started");
        thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(call("GET", "/health", "10.0.0.1", None).0, 200);

    let a = "aaaaaaaa-0000-4000-8000-000000000001";
    let b = "bbbbbbbb-0000-4000-8000-000000000002";
    let c = "cccccccc-0000-4000-8000-000000000003";
    // A joins, not shown: first of one.
    let (status, place) = call("POST", "/v1/me", "10.0.0.2", Some(year(a, 'a', 1_000_000_000, None)));
    assert_eq!(status, 200, "{place}");
    assert_eq!(place["people"], 1);
    assert_eq!(place["tokens"], json!({ "place": 1, "top": 100.0 }));
    assert_eq!(place["shown"], false);

    // B, with more tokens, is shown as octo, which GitHub confirms.
    let (status, place) = call("POST", "/v1/me", "10.0.0.3", Some(year(b, 'b', 3_000_000_000, Some("octo-key"))));
    assert_eq!(status, 200, "{place}");
    assert_eq!((place["people"].clone(), place["tokens"].clone()), (json!(2), json!({ "place": 1, "top": 50.0 })));
    assert_eq!((place["shown"].clone(), place["login"].clone()), (json!(true), json!("octo")));

    let (_, index) = call("GET", "/v1/index?year=2026", "10.0.0.4", None);
    assert_eq!(index["people"], 2);
    assert_eq!(index["leaderboard"].as_array().unwrap().len(), 1, "only who chose to be shown: {index}");
    assert_eq!(index["leaderboard"][0]["login"], "octo");
    assert_eq!(index["middle"]["tokens"], 2_000_000_000_i64);

    // Ranked by another measure: B has more tokens, C (below) more days; only known measures.
    let mut more_days = year(c, 'c', 2_000_000_000, Some("mona-key"));
    more_days["figures"]["days"] = json!(200);
    assert_eq!(call("POST", "/v1/me", "10.0.0.10", Some(more_days)).0, 200);
    let (_, by_days) = call("GET", "/v1/index?year=2026&by=days", "10.0.0.4", None);
    assert_eq!(by_days["by"], "days");
    assert_eq!((by_days["leaderboard"][0]["login"].clone(), by_days["leaderboard"][1]["login"].clone()), (json!("mona"), json!("octo")), "{by_days}");
    let (_, by_tokens) = call("GET", "/v1/index?year=2026&by=tokens&limit=1", "10.0.0.4", None);
    assert_eq!(by_tokens["leaderboard"].as_array().unwrap().len(), 1);
    assert_eq!(by_tokens["leaderboard"][0]["login"], "octo");
    assert_eq!(call("GET", "/v1/index?year=2026&by=tokens;drop%20table%20people", "10.0.0.4", None).0, 400);
    // C leaves the board again, so what follows starts as it was.
    assert_eq!(call("POST", "/v1/me", "10.0.0.10", Some(year(c, 'c', 2_000_000_000, None))).0, 200);

    // Someone else cannot change or delete A: the secret is A's alone.
    assert_eq!(call("POST", "/v1/me", "10.0.0.5", Some(year(a, 'f', 5, None))).0, 403);
    assert_eq!(call("POST", "/v1/me/delete", "10.0.0.5", Some(json!({ "id": a, "secret": "f".repeat(64) }))).0, 403);
    // A sign-in GitHub refuses cannot put a name on the board, and neither can none.
    assert_eq!(call("POST", "/v1/me", "10.0.0.6", Some(year(a, 'a', 5, Some("stolen")))).0, 400);
    let mut unnamed = year(a, 'a', 5, None);
    unnamed["show"] = json!(true);
    let (status, why) = call("POST", "/v1/me", "10.0.0.6", Some(unnamed));
    assert_eq!(status, 400, "{why}");

    // The same GitHub account from another computer: that one is shown now, not B.
    assert_eq!(call("POST", "/v1/me", "10.0.0.7", Some(year(c, 'c', 2_000_000_000, Some("octo-key")))).0, 200);
    let (_, index) = call("GET", "/v1/index?year=2026", "10.0.0.4", None);
    assert_eq!(index["leaderboard"].as_array().unwrap().len(), 1, "{index}");
    assert_eq!(index["leaderboard"][0]["tokens"], 2_000_000_000_i64);

    // A deletes itself: gone, everything.
    let (status, done) = call("POST", "/v1/me/delete", "10.0.0.2", Some(json!({ "id": a, "secret": "a".repeat(64) })));
    assert_eq!((status, done["deleted"].clone()), (200, json!(1)));
    assert_eq!(call("GET", "/v1/index?year=2026", "10.0.0.4", None).1["people"], 2);

    // Out of range, not JSON, too large.
    let mut impossible = year(a, 'a', 5, None);
    impossible["figures"]["days"] = json!(999);
    assert_eq!(call("POST", "/v1/me", "10.0.0.8", Some(impossible)).0, 400);
    assert_eq!(call("POST", "/v1/me", "10.0.0.8", Some(json!("x".repeat(20_000)))).0, 413);

    // Six writes a minute from one address; the seventh waits.
    let statuses: Vec<u16> = (0..7).map(|_| call("POST", "/v1/me", "10.0.0.9", Some(year(c, 'c', 2_000_000_000, None))).0).collect();
    assert_eq!(statuses, [200, 200, 200, 200, 200, 200, 429]);

    // Nothing in the table could name a project, a folder or a prompt.
    let columns: Vec<String> = admin
        .query("select column_name::text from information_schema.columns where table_name = 'people' order by ordinal_position", &[])
        .unwrap()
        .iter()
        .map(|r| r.get(0))
        .collect();
    assert_eq!(
        columns.join(" "),
        "id year secret_hash tokens fresh output days streak peak_hour conversations prompts projects commits claude_commits \
         top_model shown github_id github_login version created_at updated_at"
    );
}


/// Signing in with GitHub on the web: the server sends the browser to GitHub with PKCE, turns
/// the code into a key with the client secret, hands Paddock a one-time ticket, and renews.
#[test]
fn signs_in_with_github_on_the_web() {
    use sha2::{Digest, Sha256};
    use std::sync::{Arc, Mutex};
    const WEB_PORT: u16 = 47883;
    const FAKE_GITHUB: u16 = 47884;
    let Ok(db) = std::env::var("PADDOCK_INDEX_TEST_DB") else {
        eprintln!("PADDOCK_INDEX_TEST_DB is not set: skipping the sign-in test.");
        return;
    };
    // GitHub's token endpoint: the code only with the secret and the verifier that matches the
    // challenge the browser was sent with; a refresh only with the secret.
    let challenge: Arc<Mutex<String>> = Arc::default();
    let expected = Arc::clone(&challenge);
    let github = tiny_http::Server::http(("127.0.0.1", FAKE_GITHUB)).unwrap();
    thread::spawn(move || {
        for mut request in github.incoming_requests() {
            let mut body = String::new();
            let _ = request.as_reader().read_to_string(&mut body);
            let field = |name: &str| body.split('&').find_map(|p| p.strip_prefix(&format!("{name}="))).unwrap_or("").to_string();
            let b64 = |bytes: &[u8]| {
                const A: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
                bytes.chunks(3).flat_map(|c| {
                    let n = c.iter().enumerate().fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
                    (0..=c.len()).map(move |i| A[(n >> (18 - 6 * i)) as usize & 63] as char)
                }).collect::<String>()
            };
            let answer = if field("client_secret") != "test-secret" {
                json!({ "error": "incorrect_client_credentials" })
            } else if field("grant_type") == "refresh_token" {
                if field("refresh_token") == "ghr_web" { json!({ "access_token": "ghu_new", "expires_in": 28800, "refresh_token": "ghr_new", "refresh_token_expires_in": 15897600, "token_type": "bearer", "scope": "" }) } else { json!({ "error": "bad_refresh_token" }) }
            } else if field("code") == "good-code" && b64(&Sha256::digest(field("code_verifier").as_bytes())) == *expected.lock().unwrap() {
                json!({ "access_token": "ghu_web", "expires_in": 28800, "refresh_token": "ghr_web", "refresh_token_expires_in": 15897600, "token_type": "bearer", "scope": "" })
            } else {
                json!({ "error": "bad_verification_code" })
            };
            let _ = request.respond(tiny_http::Response::from_string(answer.to_string()));
        }
    });
    let _server = Running(
        Command::new(env!("CARGO_BIN_EXE_paddock-index"))
            .env("DATABASE_URL", &db)
            .env("PORT", WEB_PORT.to_string())
            .env("GITHUB_CLIENT_SECRET", "test-secret")
            .env("GITHUB_WEB", format!("http://127.0.0.1:{FAKE_GITHUB}"))
            .env("PUBLIC_URL", format!("http://127.0.0.1:{WEB_PORT}"))
            .stdout(Stdio::null())
            .spawn()
            .unwrap(),
    );
    let start = Instant::now();
    while TcpStream::connect(("127.0.0.1", WEB_PORT)).is_err() {
        assert!(start.elapsed() < Duration::from_secs(20), "the server started");
        thread::sleep(Duration::from_millis(100));
    }
    // A browser that does not follow redirects, so each step can be looked at.
    let browser = ureq::AgentBuilder::new().redirects(0).build();
    let get = |path: &str| {
        let r = match browser.get(&format!("http://127.0.0.1:{WEB_PORT}{path}")).call() {
            Ok(r) => r,
            Err(ureq::Error::Status(_, r)) => r,
            Err(e) => panic!("{path}: {e}"),
        };
        (r.status(), r.header("Location").unwrap_or("").to_string())
    };
    let param = |url: &str, name: &str| url.split(['?', '&']).find_map(|p| p.strip_prefix(&format!("{name}="))).unwrap_or("").to_string();
    let paddock_state = "p".repeat(43);

    // Paddock opens the browser here; it goes on to GitHub with a challenge.
    let (status, to) = get(&format!("/auth/github?state={paddock_state}&port=4777"));
    assert_eq!(status, 302);
    assert!(to.starts_with(&format!("http://127.0.0.1:{FAKE_GITHUB}/login/oauth/authorize?client_id=Iv23li2utAKPiOEALNi0&redirect_uri=http%3A%2F%2F127.0.0.1%3A{WEB_PORT}%2Fauth%2Fcallback")), "{to}");
    *challenge.lock().unwrap() = param(&to, "code_challenge");
    let github_state = param(&to, "state");
    assert_ne!(github_state, paddock_state, "GitHub never sees Paddock's own state");

    // GitHub sends the browser back; the key is made and Paddock gets a ticket, not the key.
    let (status, to) = get(&format!("/auth/callback?code=good-code&state={github_state}"));
    assert_eq!(status, 302);
    assert!(to.starts_with(&format!("http://127.0.0.1:4777/github/signed-in?state={paddock_state}&ticket=")), "{to}");
    assert!(!to.contains("ghu_"), "the key is never in an address");
    let ticket = param(&to, "ticket");
    assert_eq!(get(&format!("/auth/callback?code=good-code&state={github_state}")).0, 400, "a state is used once");

    // Paddock redeems the ticket: once, and only with its own state.
    assert_eq!(call("POST", &format!(":{WEB_PORT}/auth/redeem"), "10.1.0.1", Some(json!({ "ticket": ticket, "state": "q".repeat(43) }))).0, 400);
    let (_, to) = get(&format!("/auth/github?state={paddock_state}&port=4777"));
    *challenge.lock().unwrap() = param(&to, "code_challenge");
    let (_, to) = get(&format!("/auth/callback?code=good-code&state={}", param(&to, "state")));
    let ticket = param(&to, "ticket");
    let (status, key) = call("POST", &format!(":{WEB_PORT}/auth/redeem"), "10.1.0.1", Some(json!({ "ticket": ticket, "state": paddock_state })));
    assert_eq!((status, key["access_token"].clone(), key["refresh_token"].clone()), (200, json!("ghu_web"), json!("ghr_web")));
    assert_eq!(call("POST", &format!(":{WEB_PORT}/auth/redeem"), "10.1.0.1", Some(json!({ "ticket": ticket, "state": paddock_state }))).0, 400, "once");

    // Cancelled on GitHub: back to Paddock, saying so.
    let (_, to) = get(&format!("/auth/github?state={paddock_state}&port=4777"));
    let (_, to) = get(&format!("/auth/callback?error=access_denied&state={}", param(&to, "state")));
    assert_eq!(to, format!("http://127.0.0.1:4777/github/signed-in?state={paddock_state}&error=denied"));

    // Renewing a key made this way needs the secret, so it comes here too.
    let (status, key) = call("POST", &format!(":{WEB_PORT}/auth/refresh"), "10.1.0.2", Some(json!({ "refreshToken": "ghr_web" })));
    assert_eq!((status, key["access_token"].clone()), (200, json!("ghu_new")));
    let (status, why) = call("POST", &format!(":{WEB_PORT}/auth/refresh"), "10.1.0.2", Some(json!({ "refreshToken": "stale" })));
    assert_eq!((status, why["error"].clone()), (400, json!("bad_refresh_token")));
}
