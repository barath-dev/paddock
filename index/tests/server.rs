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
    let url = format!("http://127.0.0.1:{PORT}{path}");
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

