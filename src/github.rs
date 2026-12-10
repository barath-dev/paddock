//! Connecting GitHub with basic access, and the public year it adds.
//!
//! Paddock's GitHub App asks for no permissions, so its key reads only what anyone can see
//! on the person's profile. Signing in proves the profile is theirs (for the leaderboard)
//! and lets Paddock use GitHub's API rather than its web pages. There are two ways in:
//!
//! - Sign in with GitHub, on the web: the browser goes to GitHub and comes back to Paddock.
//!   GitHub needs the app's client secret for this, which cannot be kept inside a program
//!   everyone downloads, so Paddock's server (api.paddockcli.com, index/src/auth.rs) does that
//!   one step and hands back a one-time ticket that Paddock redeems for the key. Keys made
//!   this way are renewed through that server too.
//! - With a code (GitHub's device flow): the page shows a code, the person enters it on
//!   github.com, and Paddock waits for the key. No client secret and no other server: the
//!   fallback when Paddock's server cannot be reached.
//!
//! The key is kept in github.json in Paddock's folder, readable only by its owner, and is
//! never sent to the page. It lasts eight hours and is renewed with its refresh token, which
//! GitHub replaces each time. Requests go through the system's curl with everything on its
//! standard input, so the key never appears in the list of processes.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;
use std::time::Duration;

use serde_json::{json, Value};

use crate::index;
use crate::os;
use crate::proc;
use crate::store::{self, state_dir, state_file};
use crate::util::{err, iso_to_ms, ms_to_date, now_ms, setting, Error, Result, NAME};

/// Paddock's GitHub App. A client ID is public by design; there is no secret.
const CLIENT_ID: &str = "Iv23li2utAKPiOEALNi0";
const DEVICE_GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
/// Where people can see the apps they have let in, and take Paddock's access back.
pub const MANAGE_URL: &str = "https://github.com/settings/apps/authorizations";
/// How long the year's figures are kept before asking GitHub again, and how long after a
/// failed try before trying again.
const STATS_EVERY_MS: i64 = 24 * 60 * 60 * 1000;
const RETRY_AFTER_MS: i64 = 60 * 60 * 1000;
/// The key is renewed when it has less than this left.
const RENEW_BEFORE_MS: i64 = 5 * 60 * 1000;
const TIMEOUT: Duration = Duration::from_secs(20);

/// PADDOCK_GITHUB_BASE sends every request somewhere else, for the tests.
fn base() -> Option<String> {
    setting("GITHUB_BASE").map(|b| b.to_string_lossy().trim_end_matches('/').to_string())
}

fn web(path: &str) -> String {
    format!("{}{path}", base().unwrap_or_else(|| "https://github.com".into()))
}

fn api(path: &str) -> String {
    format!("{}{path}", base().unwrap_or_else(|| "https://api.github.com".into()))
}

fn key_file() -> PathBuf {
    state_file("github.json")
}

fn stats_file() -> PathBuf {
    state_file("github-stats.json")
}

// ------------------------------------------------------------------- requests

/// A value for curl's configuration: in double quotes, with what is special in them escaped.
fn quoted(value: &str) -> String {
    let mut out = String::from("\"");
    for c in value.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

/// Fields as a form sends them.
fn form(fields: &[(&str, &str)]) -> String {
    let encode = |text: &str| {
        text.bytes()
            .map(|b| match b {
                b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
                _ => format!("%{b:02X}"),
            })
            .collect::<String>()
    };
    fields.iter().map(|(k, v)| format!("{}={}", encode(k), encode(v))).collect::<Vec<_>>().join("&")
}

pub(crate) enum Body<'a> {
    Form(&'a [(&'a str, &'a str)]),
    Json(&'a Value),
}

/// One request to GitHub: the HTTP status and the JSON answer.
fn request(url: &str, body: Body, key: Option<&str>) -> Result<(u16, Value)> {
    fetch("GitHub", url, body, key)
}

/// One request to a service (GitHub, or Paddock's index): the HTTP status and the JSON answer.
pub(crate) fn fetch(service: &str, url: &str, body: Body, key: Option<&str>) -> Result<(u16, Value)> {
    let Some(curl) = os::which("curl") else {
        return err(format!("Reaching {service} needs curl, which was not found on this computer."));
    };
    let agent = format!("{NAME}/{}", env!("CARGO_PKG_VERSION"));
    let mut config = vec![
        format!("url = {}", quoted(url)),
        format!("user-agent = {}", quoted(&agent)),
        format!("header = {}", quoted("Accept: application/json")),
        format!("max-time = {}", TIMEOUT.as_secs()),
        "silent".to_string(),
        "show-error".to_string(),
        // The status follows the answer on a line of its own.
        format!("write-out = {}", quoted("\n%{http_code}")),
    ];
    if let Some(key) = key {
        config.push(format!("header = {}", quoted(&format!("Authorization: Bearer {key}"))));
    }
    // data-raw, not data: a value starting with @ is never read as a file name.
    match body {
        Body::Form(fields) => config.push(format!("data-raw = {}", quoted(&form(fields)))),
        Body::Json(value) => {
            config.push(format!("header = {}", quoted("Content-Type: application/json")));
            config.push(format!("data-raw = {}", quoted(&value.to_string())));
        }
    }
    let mut cmd = Command::new(curl);
    cmd.args(["--config", "-"]);
    let out = proc::run_with_input(&mut cmd, config.join("\n").as_bytes(), TIMEOUT + Duration::from_secs(5))?;
    if !out.ok {
        return err(format!("Could not reach {service}: {}", out.last_line()));
    }
    let (answer, status) = out.stdout.rsplit_once('\n').unwrap_or(("", out.stdout.as_str()));
    let status = status.trim().parse::<u16>().unwrap_or(0);
    Ok((status, serde_json::from_str(answer).unwrap_or(Value::Null)))
}

/// A GraphQL query, answered with its data.
fn graphql(key: &str, query: &str, variables: Value) -> Result<Value> {
    let (status, answer) = request(&api("/graphql"), Body::Json(&json!({ "query": query, "variables": variables })), Some(key))?;
    if status == 401 {
        return err("GitHub no longer accepts Paddock's sign-in. Connect GitHub again.");
    }
    if let Some(message) = answer.pointer("/errors/0/message").and_then(Value::as_str) {
        return err(format!("GitHub said: {message}"));
    }
    match answer.get("data") {
        Some(data) if data.is_object() => Ok(data.clone()),
        _ => err(format!("GitHub answered {status} without the figures.")),
    }
}

// ------------------------------------------------------------------ the key

fn saved() -> Option<Value> {
    Some(store::read_json_or_null(&key_file())).filter(Value::is_object)
}

fn save(value: &Value) -> Result<()> {
    save_private(&key_file(), value)
}

/// Written so that no other user of the computer can read it, at any moment.
pub(crate) fn save_private(path: &Path, value: &Value) -> Result<()> {
    fs::create_dir_all(state_dir())?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let text = serde_json::to_string_pretty(value).map_err(|e| Error(e.to_string()))? + "\n";
    fs::write(&tmp, "")?;
    os::restrict_to_owner(&tmp)?;
    fs::write(&tmp, text)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

/// The key and its refresh token from a GitHub answer, into what is saved.
fn take_key(saved: &mut Value, answer: &Value) -> Result<()> {
    let token = answer.get("access_token").and_then(Value::as_str).ok_or_else(|| Error("GitHub sent no key.".into()))?;
    let now = now_ms();
    let after = |field: &str| answer.get(field).and_then(Value::as_i64).map(|seconds| now + seconds * 1000);
    saved["token"] = json!(token);
    // An app whose keys do not run out sends neither: then nothing is renewed.
    saved["tokenExpiresAt"] = json!(after("expires_in"));
    saved["refreshToken"] = json!(answer.get("refresh_token").and_then(Value::as_str));
    saved["refreshExpiresAt"] = json!(after("refresh_token_expires_in"));
    Ok(())
}

static RENEWING: Mutex<()> = Mutex::new(());

/// The key for a request, renewed first when it is about to run out; None when GitHub is
/// not connected.
pub(crate) fn key() -> Result<Option<String>> {
    // One renewal at a time: GitHub replaces the refresh token, so a second would fail.
    let _one = RENEWING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    let Some(mut saved) = saved() else { return Ok(None) };
    let Some(token) = saved.get("token").and_then(Value::as_str).map(String::from) else { return Ok(None) };
    let now = now_ms();
    if !saved.get("tokenExpiresAt").and_then(Value::as_i64).is_some_and(|at| at - now < RENEW_BEFORE_MS) {
        return Ok(Some(token));
    }
    let refresh = saved.get("refreshToken").and_then(Value::as_str).unwrap_or_default().to_string();
    let refresh_alive = !refresh.is_empty() && !saved.get("refreshExpiresAt").and_then(Value::as_i64).is_some_and(|at| at <= now);
    let answer = if !refresh_alive {
        Value::Null
    } else if saved.get("via").and_then(Value::as_str) == Some("web") {
        // Made by signing in on the web: renewing needs the client secret, which only Paddock's
        // server has.
        fetch("Paddock's sign-in server", &format!("{}/auth/refresh", index::base()), Body::Json(&json!({ "refreshToken": refresh })), None)?.1
    } else {
        request(&web("/login/oauth/access_token"), Body::Form(&[("client_id", CLIENT_ID), ("grant_type", "refresh_token"), ("refresh_token", &refresh)]), None)?.1
    };
    if answer.get("access_token").is_none() {
        // Taken back on github.com, or unused for six months: the person signs in again.
        signed_out(&mut saved, "GitHub ended Paddock’s sign-in. Connect GitHub again.")?;
        return err("GitHub ended Paddock’s sign-in. Connect GitHub again.");
    }
    take_key(&mut saved, &answer)?;
    save(&saved)?;
    Ok(saved.get("token").and_then(Value::as_str).map(String::from))
}

/// Forget the key, keep who it was, and say why.
fn signed_out(saved: &mut Value, why: &str) -> Result<()> {
    let login = saved.get("login").cloned().unwrap_or(Value::Null);
    *saved = json!({ "login": login, "signedOut": why });
    save(saved)
}

// --------------------------------------------------------------- signing in

#[derive(Clone)]
struct SignIn {
    /// Which sign-in this is; GitHub's device code, kept only in memory.
    device: String,
    user_code: String,
    uri: String,
    expires_at: i64,
    error: Option<String>,
}

static SIGN_IN: Mutex<Option<SignIn>> = Mutex::new(None);

fn current() -> Option<SignIn> {
    SIGN_IN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).clone()
}

/// Ask GitHub for a code to show, and wait for the key in the background.
pub fn connect() -> Result<Value> {
    if current().is_some_and(|s| s.error.is_none() && s.expires_at > now_ms()) {
        return Ok(status());
    }
    let (status_code, answer) = request(&web("/login/device/code"), Body::Form(&[("client_id", CLIENT_ID)]), None)?;
    let text = |field: &str| answer.get(field).and_then(Value::as_str).map(String::from);
    let (Some(device), Some(user_code), Some(uri)) = (text("device_code"), text("user_code"), text("verification_uri")) else {
        let why = text("error_description").or_else(|| text("error")).unwrap_or_else(|| format!("status {status_code}"));
        return err(format!("GitHub did not start the sign-in: {why}"));
    };
    let expires_at = now_ms() + answer.get("expires_in").and_then(Value::as_i64).unwrap_or(900) * 1000;
    let interval = answer.get("interval").and_then(Value::as_u64).unwrap_or(5).max(1);
    *SIGN_IN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(SignIn { device: device.clone(), user_code, uri, expires_at, error: None });
    thread::spawn(move || {
        let outcome = wait_for_key(&device, interval, expires_at);
        let mut sign_in = SIGN_IN.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        // Only if it is still this sign-in: not cancelled, nor replaced by a newer one.
        if sign_in.as_ref().is_some_and(|s| s.device == device) {
            match outcome {
                Ok(()) => *sign_in = None,
                Err(e) => sign_in.as_mut().unwrap().error = Some(e.0),
            }
        }
    });
    Ok(status())
}

/// A web sign-in in progress: the state Paddock made, until when it is good, and the page to
/// go back to.
static WEB: Mutex<Option<(String, i64, String)>> = Mutex::new(None);
const WEB_FOR_MS: i64 = 10 * 60 * 1000;

fn web_waiting() -> bool {
    WEB.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).as_ref().is_some_and(|(_, until, _)| *until > now_ms())
}

/// A page of this server to go back to: a path, never another site (`//host`) or anything that
/// could break out of the Location header.
fn local_page(back: &str) -> String {
    let fine = back.starts_with('/') && !back.starts_with("//") && back.len() <= 512 && back.bytes().all(|b| (0x21..0x7f).contains(&b) && b != b'\\');
    if fine { back.to_string() } else { "/".into() }
}

/// Sign in with GitHub on the web: where to send the browser, in the same tab. It comes back
/// to this server's /github/signed-in, on `port`, and from there to `back`.
pub fn connect_web(port: u16, back: &str) -> Result<Value> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| Error(format!("no random source: {e}")))?;
    let state: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
    *WEB.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some((state.clone(), now_ms() + WEB_FOR_MS, local_page(back)));
    let mut answer = status();
    answer["url"] = json!(format!("{}/auth/github?state={state}&port={port}", index::base()));
    Ok(answer)
}

/// The browser's way back from GitHub, through Paddock's server: `?state=&ticket=`, or
/// `?state=&error=`. Only a state this Paddock made, and only once. Answers the page to go
/// back to.
pub fn web_signed_in(query: &str) -> Result<String> {
    let param = |name: &str| query.split('&').find_map(|p| p.strip_prefix(name)?.strip_prefix('=')).unwrap_or("");
    let state = param("state");
    let ours = WEB.lock().unwrap_or_else(|poisoned| poisoned.into_inner()).take();
    let back = match ours {
        Some((expected, until, back)) if !state.is_empty() && expected == state && until > now_ms() => back,
        Some(other) if other.0 != state => {
            // Someone else's link: leave the real sign-in waiting.
            *WEB.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = Some(other);
            return err("This link is not from a sign-in this Paddock started. Open Paddock and sign in again.");
        }
        _ => return err("This sign-in has expired or was already used. Open Paddock and sign in again."),
    };
    match param("error") {
        "" => {}
        "denied" => return err("You cancelled on GitHub, so Paddock is not connected."),
        _ => return err("GitHub did not complete the sign-in. Try again, or use a code instead."),
    }
    let body = json!({ "ticket": param("ticket"), "state": state });
    let (code, answer) = fetch("Paddock's sign-in server", &format!("{}/auth/redeem", index::base()), Body::Json(&body), None)?;
    if code != 200 {
        return err(answer.get("error").and_then(Value::as_str).unwrap_or("Paddock's sign-in server did not hand over the key.").to_string());
    }
    // The code-based sign-in, if one was also waiting, is no longer needed.
    *SIGN_IN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    finish(&answer, "web")?;
    Ok(back)
}

fn still_waiting(device: &str) -> bool {
    current().is_some_and(|s| s.device == device && s.error.is_none())
}

/// Ask for the key every `interval` seconds, as GitHub says, until the code is entered.
fn wait_for_key(device: &str, mut interval: u64, expires_at: i64) -> Result<()> {
    loop {
        thread::sleep(Duration::from_secs(interval));
        if !still_waiting(device) {
            return Ok(());
        }
        if now_ms() >= expires_at {
            return err("The code ran out before it was entered. Connect again for a new one.");
        }
        let fields = [("client_id", CLIENT_ID), ("device_code", device), ("grant_type", DEVICE_GRANT)];
        // A moment without the network is not the end of it: try again until the code runs out.
        let Ok((_, answer)) = request(&web("/login/oauth/access_token"), Body::Form(&fields), None) else { continue };
        match answer.get("error").and_then(Value::as_str) {
            Some("authorization_pending") => {}
            Some("slow_down") => interval = answer.get("interval").and_then(Value::as_u64).unwrap_or(interval + 5),
            Some("expired_token") => return err("The code ran out before it was entered. Connect again for a new one."),
            Some("access_denied") => return err("The sign-in was cancelled on GitHub."),
            Some(other) => return err(format!("GitHub said: {}", answer.get("error_description").and_then(Value::as_str).unwrap_or(other))),
            None => {
                if !still_waiting(device) {
                    return Ok(());
                }
                return finish(&answer, "code");
            }
        }
    }
}

/// Keep the key, with who it belongs to, then fetch the year's figures.
fn finish(answer: &Value, via: &str) -> Result<()> {
    let mut saved = json!({ "via": via });
    take_key(&mut saved, answer)?;
    let token = saved["token"].as_str().unwrap_or_default().to_string();
    let viewer = graphql(&token, "{ viewer { login avatarUrl } }", json!({}))?;
    saved["login"] = viewer.pointer("/viewer/login").cloned().unwrap_or(Value::Null);
    saved["avatarUrl"] = viewer.pointer("/viewer/avatarUrl").cloned().unwrap_or(Value::Null);
    saved["connectedAt"] = json!(now_ms());
    save(&saved)?;
    let _ = fs::remove_file(stats_file());
    let _ = refresh_stats();
    Ok(())
}

/// Forget the key and the figures. GitHub's own list of apps is where access is taken back:
/// without a client secret, Paddock cannot do that for the person.
pub fn disconnect() -> Result<Value> {
    *SIGN_IN.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    *WEB.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = None;
    {
        let _one = RENEWING.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
        for file in [key_file(), stats_file()] {
            match fs::remove_file(&file) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
                _ => {}
            }
        }
    }
    Ok(status())
}

// ------------------------------------------------------------------ the year

const YEAR_QUERY: &str = "query($from: DateTime!, $to: DateTime!, $lastFrom: DateTime!, $lastTo: DateTime!) {
  viewer {
    login createdAt followers { totalCount }
    thisYear: contributionsCollection(from: $from, to: $to) {
      restrictedContributionsCount
      contributionCalendar { totalContributions weeks { contributionDays { date contributionCount } } }
    }
    lastYear: contributionsCollection(from: $lastFrom, to: $lastTo) { contributionCalendar { totalContributions } }
    repositories(first: 100, privacy: PUBLIC, ownerAffiliations: OWNER, orderBy: {field: PUSHED_AT, direction: DESC}) {
      nodes { createdAt pushedAt stargazerCount primaryLanguage { name } }
    }
  }
}";

/// This year's public figures from GitHub, kept in github-stats.json.
pub fn refresh_stats() -> Result<Value> {
    let result = (|| {
        let Some(key) = key()? else { return err("GitHub is not connected.") };
        let year: i64 = ms_to_date(now_ms())[..4].parse().unwrap_or(1970);
        let vars = json!({
            "from": format!("{year}-01-01T00:00:00Z"),
            "to": crate::util::now_iso(),
            "lastFrom": format!("{}-01-01T00:00:00Z", year - 1),
            "lastTo": format!("{}-12-31T23:59:59Z", year - 1),
        });
        let data = graphql(&key, YEAR_QUERY, vars)?;
        Ok(summarize(data.get("viewer").unwrap_or(&Value::Null), year))
    })();
    let mut kept = store::read_json_or_null(&stats_file());
    if !kept.is_object() {
        kept = json!({});
    }
    kept["triedAt"] = json!(now_ms());
    match &result {
        Ok(figures) => {
            kept["figures"] = figures.clone();
            kept["fetchedAt"] = json!(now_ms());
            kept["error"] = Value::Null;
        }
        Err(e) => kept["error"] = json!(e.0),
    }
    if saved().is_some_and(|s| s.get("token").is_some()) {
        store::write_json(&stats_file(), &kept, false)?;
    }
    result
}

/// Only numbers, and languages: no repository's name is kept.
fn summarize(viewer: &Value, year: i64) -> Value {
    let prefix = format!("{year}-");
    let days: Vec<(String, i64)> = viewer
        .pointer("/thisYear/contributionCalendar/weeks")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|week| week.get("contributionDays")?.as_array())
        .flatten()
        .filter_map(|day| Some((day.get("date")?.as_str()?.to_string(), day.get("contributionCount")?.as_i64()?)))
        .filter(|(date, _)| date.starts_with(&prefix))
        .collect();
    let (mut run, mut best) = (0, 0);
    for (_, count) in &days {
        run = if *count > 0 { run + 1 } else { 0 };
        best = best.max(run);
    }
    // The first of the busiest days.
    let busiest = days.iter().fold(None::<&(String, i64)>, |top, day| match top {
        Some(top) if top.1 >= day.1 => Some(top),
        _ => Some(day),
    });
    let repos: Vec<&Value> = viewer.pointer("/repositories/nodes").and_then(Value::as_array).into_iter().flatten().collect();
    let this_year = |field: &str, repo: &Value| repo.get(field).and_then(Value::as_str).is_some_and(|at| at.starts_with(&prefix));
    let mut languages: Vec<(String, i64)> = Vec::new();
    for repo in repos.iter().filter(|r| this_year("pushedAt", r)) {
        if let Some(name) = repo.pointer("/primaryLanguage/name").and_then(Value::as_str) {
            match languages.iter_mut().find(|(n, _)| n == name) {
                Some(entry) => entry.1 += 1,
                None => languages.push((name.to_string(), 1)),
            }
        }
    }
    languages.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    languages.truncate(5);
    let made: Vec<&&Value> = repos.iter().filter(|r| this_year("createdAt", r)).collect();
    let total = |path: &str| viewer.pointer(path).and_then(Value::as_i64).unwrap_or(0);
    json!({
        "year": year,
        "contributions": total("/thisYear/contributionCalendar/totalContributions"),
        "lastYear": total("/lastYear/contributionCalendar/totalContributions"),
        // Private work shows as a count, if the profile is set to show it.
        "privateCounted": total("/thisYear/restrictedContributionsCount"),
        "activeDays": days.iter().filter(|(_, count)| *count > 0).count(),
        "bestStreak": best,
        "busiestDay": busiest.filter(|day| day.1 > 0).map(|(date, count)| json!({ "date": date, "count": count })),
        "calendar": { "from": days.first().map(|(date, _)| date.clone()), "counts": days.iter().map(|(_, count)| count).collect::<Vec<_>>() },
        "languages": languages.iter().map(|(name, count)| json!([name, count])).collect::<Vec<_>>(),
        "reposMade": made.len(),
        "starsOnThem": made.iter().filter_map(|r| r.get("stargazerCount").and_then(Value::as_i64)).sum::<i64>(),
        "memberSince": viewer.get("createdAt").and_then(Value::as_str).and_then(iso_to_ms).map(|ms| ms_to_date(ms)[..4].to_string()),
        "followers": total("/followers/totalCount"),
    })
}

static REFRESHING: AtomicBool = AtomicBool::new(false);

/// What the page shows: never the key itself. Figures older than a day are fetched again
/// in the background.
/// The connected account's name, without asking GitHub.
pub(crate) fn login() -> Option<String> {
    let saved = saved()?;
    saved.get("token").and_then(Value::as_str)?;
    saved.get("login").and_then(Value::as_str).map(str::to_string)
}

pub fn status() -> Value {
    let saved = saved().unwrap_or_else(|| json!({}));
    let connected = saved.get("token").and_then(Value::as_str).is_some();
    let stats = if connected { store::read_json_or_null(&stats_file()) } else { Value::Null };
    let at = |field: &str| stats.get(field).and_then(Value::as_i64).unwrap_or(0);
    let now = now_ms();
    if connected && now - at("fetchedAt") > STATS_EVERY_MS && now - at("triedAt") > RETRY_AFTER_MS && !REFRESHING.swap(true, Ordering::SeqCst) {
        thread::spawn(|| {
            let _ = refresh_stats();
            REFRESHING.store(false, Ordering::SeqCst);
        });
    }
    let sign_in = current().map(|s| json!({ "userCode": s.user_code, "verificationUri": s.uri, "expiresAt": s.expires_at, "error": s.error }));
    json!({
        "connected": connected,
        "login": saved.get("login"),
        "connectedAt": saved.get("connectedAt"),
        "signedOut": saved.get("signedOut"),
        "signIn": sign_in,
        // A web sign-in is waiting for the browser to come back.
        "webWaiting": web_waiting(),
        "via": saved.get("via"),
        "avatarUrl": saved.get("avatarUrl"),
        "figures": stats.get("figures"),
        "fetchedAt": stats.get("fetchedAt"),
        "error": stats.get("error"),
        "manageUrl": MANAGE_URL,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn values_for_curl_are_quoted() {
        assert_eq!(quoted(r#"a "b" \c"#), r#""a \"b\" \\c""#);
        assert_eq!(quoted("one\ntwo"), r#""one\ntwo""#);
        // JSON keeps its own escapes: \n inside a string stays two characters.
        assert_eq!(quoted(r#"{"q":"a\nb"}"#), r#""{\"q\":\"a\\nb\"}""#);
    }

    #[test]
    fn forms_are_encoded() {
        assert_eq!(form(&[("client_id", "Iv23x"), ("grant_type", DEVICE_GRANT)]), "client_id=Iv23x&grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code");
        assert_eq!(form(&[("a", "b c&d=é")]), "a=b%20c%26d%3D%C3%A9");
    }

    #[test]
    fn a_year_becomes_numbers() {
        let day = |date: &str, count: i64| json!({ "date": date, "contributionCount": count });
        let viewer = json!({
            "createdAt": "2021-03-04T10:00:00Z",
            "followers": { "totalCount": 25 },
            "thisYear": {
                "restrictedContributionsCount": 7,
                "contributionCalendar": { "totalContributions": 12, "weeks": [
                    { "contributionDays": [day("2025-12-31", 9), day("2026-01-01", 2), day("2026-01-02", 3)] },
                    { "contributionDays": [day("2026-01-03", 0), day("2026-01-04", 3), day("2026-01-05", 1), day("2026-01-06", 3)] },
                ] },
            },
            "lastYear": { "contributionCalendar": { "totalContributions": 4 } },
            "repositories": { "nodes": [
                { "createdAt": "2026-02-01T00:00:00Z", "pushedAt": "2026-03-01T00:00:00Z", "stargazerCount": 5, "primaryLanguage": { "name": "Rust" } },
                { "createdAt": "2025-02-01T00:00:00Z", "pushedAt": "2026-04-01T00:00:00Z", "stargazerCount": 9, "primaryLanguage": { "name": "TypeScript" } },
                { "createdAt": "2026-05-01T00:00:00Z", "pushedAt": "2026-05-02T00:00:00Z", "stargazerCount": 1, "primaryLanguage": { "name": "Rust" } },
                { "createdAt": "2024-01-01T00:00:00Z", "pushedAt": "2025-01-01T00:00:00Z", "stargazerCount": 50, "primaryLanguage": { "name": "Go" } },
                { "createdAt": "2026-06-01T00:00:00Z", "pushedAt": "2026-06-01T00:00:00Z", "stargazerCount": 0, "primaryLanguage": null },
            ] },
        });
        let figures = summarize(&viewer, 2026);
        assert_eq!(figures["contributions"], 12);
        assert_eq!(figures["lastYear"], 4);
        assert_eq!(figures["privateCounted"], 7);
        // Last year's day is left out; a day with none breaks the run.
        assert_eq!(figures["activeDays"], 5);
        assert_eq!(figures["bestStreak"], 3);
        assert_eq!(figures["busiestDay"], json!({ "date": "2026-01-02", "count": 3 }));
        assert_eq!(figures["calendar"], json!({ "from": "2026-01-01", "counts": [2, 3, 0, 3, 1, 3] }));
        // Languages of public repositories worked on this year; Go's was last year.
        assert_eq!(figures["languages"], json!([["Rust", 2], ["TypeScript", 1]]));
        assert_eq!(figures["reposMade"], 3);
        assert_eq!(figures["starsOnThem"], 6);
        assert_eq!(figures["memberSince"], "2021");
        assert_eq!(figures["followers"], 25);
    }
}
