//! Paddock's global AI index (index/ in this repository, at api.paddockcli.com): where this
//! year sits among everyone who joined, and a leaderboard of those who chose to be shown by
//! their GitHub name. Off until the person joins in Settings.
//!
//! Once joined, this year's totals go to the index once a day while a page is open, and the
//! place comes back. Only totals: tokens, days used, longest streak, busiest hour, how many
//! conversations, prompts and projects, commits and those with Claude, and the top model.
//! Never prompts, project or folder names, or paths. To be shown, Paddock's GitHub sign-in
//! goes along so the index can ask GitHub whose it is; the index does not keep it.
//!
//! This computer is a random id with a secret only it knows, kept in index.json, readable only
//! by its owner. Leaving deletes everything this computer sent, then forgets both.

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::thread;

use serde_json::{json, Value};

use crate::github::{self, Body};
use crate::history;
use crate::loops;
use crate::store::{self, state_file};
use crate::util::{civil_from_days, days_from_civil, err, now_ms, setting, Error, Result};
use crate::wrapped;

/// Where people can see the leaderboard.
pub const LEADERBOARD_URL: &str = "https://paddockcli.com/leaderboard/";
const SEND_EVERY_MS: i64 = 24 * 60 * 60 * 1000;
const RETRY_AFTER_MS: i64 = 60 * 60 * 1000;

/// PADDOCK_INDEX_BASE sends every request somewhere else, for the tests. Signing in with
/// GitHub on the web goes through the same server (see github.rs).
pub(crate) fn base() -> String {
    setting("INDEX_BASE").map(|b| b.to_string_lossy().trim_end_matches('/').to_string()).unwrap_or_else(|| "https://api.paddockcli.com".into())
}

fn file() -> PathBuf {
    state_file("index.json")
}

fn saved() -> Option<Value> {
    Some(store::read_json_or_null(&file())).filter(|v| v.get("id").and_then(Value::as_str).is_some())
}

fn random_hex(bytes: usize) -> Result<String> {
    let mut buf = vec![0u8; bytes];
    getrandom::fill(&mut buf).map_err(|e| Error(format!("no random source: {e}")))?;
    Ok(buf.iter().map(|b| format!("{b:02x}")).collect())
}

/// A version 4 UUID.
fn new_id() -> Result<String> {
    let h = random_hex(16)?;
    let variant = ["8", "9", "a", "b"][usize::from_str_radix(&h[16..17], 16).unwrap_or(0) % 4];
    Ok(format!("{}-{}-4{}-{}{}-{}", &h[0..8], &h[8..12], &h[13..16], variant, &h[17..20], &h[20..32]))
}

/// The year on this computer's own calendar, and its start and end as hours since 1970, UTC.
fn this_year(offset: i64) -> (i64, i64, i64) {
    let local_day = (now_ms() / 1000 + offset * 60).div_euclid(86_400);
    let (year, ..) = civil_from_days(local_day);
    let hour = |y: i64| (days_from_civil(y, 1, 1) * 86_400 - offset * 60).div_euclid(3600);
    (year, hour(year), hour(year + 1))
}

static SENDING: Mutex<()> = Mutex::new(());
static REFRESHING: AtomicBool = AtomicBool::new(false);

/// Send this year's totals and keep the place that comes back.
fn send(mut saved: Value) -> Result<Value> {
    let _one = SENDING.lock().unwrap_or_else(|p| p.into_inner());
    let offset = saved.get("offset").and_then(Value::as_i64).unwrap_or(0);
    let (year, from, to) = this_year(offset);
    let items = history::history_items()?;
    let verdicts = loops::assess_all(&items);
    let figures = wrapped::totals(&items, &verdicts, from, to, offset)?;
    // Shown needs GitHub to confirm the name. Without it, the year still counts, unnamed.
    let wanted = saved.get("show").and_then(Value::as_bool).unwrap_or(false);
    let key = if wanted { github::key().ok().flatten() } else { None };
    let show = key.is_some();
    saved["note"] = if wanted && !show { json!("Connect GitHub to show your name. Your year still counts, unnamed.") } else { Value::Null };
    let body = json!({
        "id": saved["id"], "secret": saved["secret"], "year": year, "version": env!("CARGO_PKG_VERSION"),
        "figures": figures, "show": show, "github": key,
    });
    saved["triedAt"] = json!(now_ms());
    let (status, answer) = match github::fetch("the index", &format!("{}/v1/me", base()), Body::Json(&body), None) {
        Ok(reply) => reply,
        Err(e) => {
            saved["error"] = json!(e.0);
            github::save_private(&file(), &saved)?;
            return Err(e);
        }
    };
    if status != 200 {
        let why = answer.get("error").and_then(Value::as_str).unwrap_or("The index did not take it.").to_string();
        saved["error"] = json!(why);
        github::save_private(&file(), &saved)?;
        return err(why);
    }
    saved["place"] = answer;
    saved["sentAt"] = json!(now_ms());
    saved["error"] = Value::Null;
    github::save_private(&file(), &saved)?;
    Ok(saved)
}

/// Send in the background: working out the year can take a while the first time (git), and
/// the page shows `sending` meanwhile.
fn send_soon(saved: Value) {
    if REFRESHING.swap(true, Ordering::SeqCst) {
        return;
    }
    thread::spawn(move || {
        let _ = send(saved);
        REFRESHING.store(false, Ordering::SeqCst);
    });
}

/// Join, or change whether the name is shown, and send. `offset`: minutes from UTC.
pub fn join(show: bool, offset: i64) -> Result<Value> {
    let mut saved = match saved() {
        Some(saved) => saved,
        None => json!({ "id": new_id()?, "secret": random_hex(32)?, "joinedAt": now_ms() }),
    };
    saved["show"] = json!(show);
    saved["offset"] = json!(offset.clamp(-14 * 60, 14 * 60));
    github::save_private(&file(), &saved)?;
    send_soon(saved);
    Ok(status())
}

/// Send now, rather than waiting for the day to pass.
pub fn send_now(offset: Option<i64>) -> Result<Value> {
    let Some(mut saved) = saved() else { return err("Join the index first.") };
    if let Some(offset) = offset {
        saved["offset"] = json!(offset.clamp(-14 * 60, 14 * 60));
        github::save_private(&file(), &saved)?;
    }
    send_soon(saved);
    Ok(status())
}

/// Delete everything this computer sent, then forget its id and secret.
pub fn leave() -> Result<Value> {
    let _one = SENDING.lock().unwrap_or_else(|p| p.into_inner());
    if let Some(saved) = saved() {
        let body = json!({ "id": saved["id"], "secret": saved["secret"] });
        let (status, answer) = github::fetch("the index", &format!("{}/v1/me/delete", base()), Body::Json(&body), None)?;
        if status != 200 {
            return err(answer.get("error").and_then(Value::as_str).unwrap_or("The index did not delete it. Try again.").to_string());
        }
    }
    match fs::remove_file(file()) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e.into()),
        _ => {}
    }
    Ok(status())
}

/// For the page: joined or not, the place, and when it was sent. Never the id or the secret.
/// Sends again in the background once a day.
pub fn status() -> Value {
    let Some(saved) = saved() else {
        return json!({ "joined": false, "leaderboardUrl": LEADERBOARD_URL });
    };
    let at = |field: &str| saved.get(field).and_then(Value::as_i64).unwrap_or(0);
    let now = now_ms();
    if now - at("sentAt") > SEND_EVERY_MS && now - at("triedAt") > RETRY_AFTER_MS {
        send_soon(saved.clone());
    }
    json!({
        "joined": true,
        "show": saved.get("show").and_then(Value::as_bool).unwrap_or(false),
        "place": saved.get("place"),
        "sentAt": saved.get("sentAt"),
        "error": saved.get("error"),
        "note": saved.get("note"),
        "sending": REFRESHING.load(Ordering::SeqCst),
        "leaderboardUrl": board_url(&saved),
    })
}

/// The leaderboard, picking you out when you're on it: shown, and GitHub still connected.
fn board_url(saved: &Value) -> String {
    let shown = saved.get("show").and_then(Value::as_bool).unwrap_or(false) && saved.get("note").is_none_or(Value::is_null);
    match github::login().filter(|_| shown) {
        Some(login) if login.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') => format!("{LEADERBOARD_URL}?you={login}"),
        _ => LEADERBOARD_URL.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_ids_and_secrets_the_index_takes() {
        let id = new_id().unwrap();
        assert_eq!(id.len(), 36);
        assert_eq!(&id[14..15], "4");
        assert!(id.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase() || c == '-'), "{id}");
        let secret = random_hex(32).unwrap();
        assert_eq!(secret.len(), 64);
        assert_ne!(new_id().unwrap(), id);
    }

    #[test]
    fn a_year_on_the_computers_own_calendar() {
        let (year, from, to) = this_year(330);
        assert!((2025..2100).contains(&year));
        // India's year starts at 18:30 UTC on 31 December: the hour that holds it.
        assert_eq!((days_from_civil(year, 1, 1) * 24 - from), 6, "{from}");
        assert_eq!(to - from, if (year % 4 == 0 && year % 100 != 0) || year % 400 == 0 { 366 * 24 } else { 365 * 24 });
    }
}
