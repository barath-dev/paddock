//! Wrapped: a year with Claude Code and Codex in numbers, worked out on this computer.
//!
//! Claude Code deletes a transcript a month after it was last used, so each conversation's
//! totals are also kept in `wrapped.json` whenever the page reads the history. What is kept
//! outlives the transcript: tokens by the hour and by model, the folder, the title, how many
//! prompts and the words typed most. Never the prompts themselves.
//!
//! The page asks for its own year (`from` and `to`, hours since 1970, UTC) and puts the hours
//! on its own days and clock; this works out the rest. It also reads `git log` in the project
//! folders (only reading), and GitHub's figures when GitHub is connected. Nothing here is sent
//! anywhere.

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::github;
use crate::history::{HistoryItem, Tokens};
use crate::proc;
use crate::store::{self, state_file};
use crate::tools::Tool;
use crate::util::{home, ms_to_iso, now_ms, tilde, Error, Result};

/// The words kept for each conversation.
pub const WORDS_KEPT: usize = 30;
/// The words shown for the year.
const WORDS_SHOWN: usize = 8;
/// Only the start of a prompt is counted: past it is mostly pasted logs, code and errors.
const WORD_CHARS: usize = 300;
const LEDGER: &str = "wrapped.json";
/// A conversation is kept this long after it was last used: this year and the one before.
const KEEP_MS: i64 = 2 * 366 * 24 * HOUR_MS;
/// While the page polls, changes are written at most this often (and always for Wrapped itself).
const WRITE_EVERY_MS: i64 = 10 * 60 * 1000;
const HOUR_MS: i64 = 3600 * 1000;
const PROJECTS_SHOWN: usize = 12;
const REPOS_MAX: usize = 40;
const GIT_TIMEOUT: Duration = Duration::from_secs(15);
/// The git figures are read again after this long.
const GIT_FRESH_MS: i64 = 30 * 60 * 1000;
/// One record per commit: its hash, author, time, Co-Authored-By lines and message, then its --shortstat.
const GIT_FORMAT: &str = "--format=%x1e%H%x1f%ae%x1f%at%x1f%(trailers:key=Co-Authored-By,valueonly,separator=%x2C)%x1f%b%x1f";

/// Words too common to say anything about the work.
const STOP: &str = "the and for you that this with are not but can have was what all any its it's from into your our out \
use using used just also then than them they their there here when where which while who will would could should about after \
again before being both each few more most other some such only own same very too off over under once does did doing done has \
had having were been get got make made want need like know see now how why yes let lets let's i'm i've i'd i'll don't doesn't \
didn't isn't aren't wasn't weren't hasn't haven't can't won't wouldn't couldn't shouldn't it'll it'd that's there's what's \
we're you're they're we've you've we'll you'll one two way thing things lot sure okay please thanks thank maybe still even \
well back new file files code look looks onto via per etc may might much many every time first last next line lines page set \
something anything everything nothing really actually right just image images";

/// Count the words of one prompt, and return how many pictures were pasted into it.
pub fn note_words(counting: &mut BTreeMap<String, u32>, prompt: &str) -> u32 {
    let images = prompt.matches("[Image #").count() as u32;
    let lower = prompt.to_lowercase().replace('’', "'");
    // Claude Code's summary when a conversation is compacted arrives as if typed.
    if lower.starts_with("this session is being continued from a previous conversation") {
        return images;
    }
    let start: String = lower.chars().take(WORD_CHARS).collect();
    for piece in start.split_whitespace() {
        let word = piece.trim_matches(|c: char| !c.is_ascii_alphanumeric());
        if is_word(word) && !STOP.split(' ').any(|stop| stop == word) {
            *counting.entry(word.to_string()).or_default() += 1;
        }
    }
    images
}

/// Plain letters, an apostrophe or a hyphen: not a path, link, file name, number or code.
fn is_word(word: &str) -> bool {
    let n = word.chars().count();
    (3..=14).contains(&n)
        && word.starts_with(|c: char| c.is_ascii_lowercase())
        && word.chars().all(|c| c.is_ascii_lowercase() || c == '\'' || c == '-')
        && !word.contains("--")
        && !word.ends_with(['\'', '-'])
}

/// The `n` words counted most, most first (ties in alphabetical order).
pub fn top_words(counting: BTreeMap<String, u32>, n: usize) -> Vec<(String, u32)> {
    let mut words: Vec<(String, u32)> = counting.into_iter().collect();
    words.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    words.truncate(n);
    words
}

// ------------------------------------------------------------------- what is kept

/// What is kept of one conversation.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Kept {
    account: String,
    tool: Tool,
    /// The folder it ran in, as the transcript says.
    cwd: String,
    title: String,
    last_at: i64,
    prompts: u32,
    /// Tokens by the hour: [hours since 1970 UTC, input, output, cache write, cache read].
    hours: Vec<[u64; 5]>,
    /// [input, output, cache write, cache read] by model.
    models: BTreeMap<String, [u64; 4]>,
    words: Vec<(String, u32)>,
    images: u32,
    /// Prompts saying a fix had not worked.
    stuck: u32,
    /// Marked as going round in circles.
    look: bool,
    artifacts: u32,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Ledger {
    /// When Paddock started keeping conversations here.
    since: i64,
    sessions: BTreeMap<String, Kept>,
}

/// The record as it is now, and whether that is written down yet.
struct Held {
    ledger: Ledger,
    unsaved: bool,
    written_at: i64,
}

static LEDGER_NOW: Mutex<Option<Held>> = Mutex::new(None);

const fn row(t: &Tokens) -> [u64; 4] {
    [t.input, t.output, t.cache_write, t.cache_read]
}

fn kept_of(item: &HistoryItem, verdict: Option<&Value>) -> Kept {
    Kept {
        account: item.account.clone(),
        tool: item.tool,
        cwd: item.cwd.clone(),
        title: item.title.clone(),
        last_at: item.last_activity,
        prompts: item.prompts,
        hours: item.hours.iter().map(|(hour, t)| [*hour as u64, t.input, t.output, t.cache_write, t.cache_read]).collect(),
        models: item.models.iter().map(|(model, t)| (model.clone(), row(t))).collect(),
        words: item.words.clone(),
        images: item.images,
        stuck: item.work.still_prompts,
        look: verdict.and_then(|v| v.get("look")).and_then(Value::as_bool).unwrap_or(false),
        artifacts: item.artifacts.len() as u32,
    }
}

/// Put what the transcripts say now beside what was kept before. A conversation whose
/// transcript is gone stays as it was last seen. True when anything changed.
fn merge(ledger: &mut Ledger, items: &[HistoryItem], verdicts: &[Value], now: i64) -> bool {
    let mut changed = false;
    if ledger.since == 0 {
        ledger.since = now;
        changed = true;
    }
    for (i, item) in items.iter().enumerate() {
        if item.hours.is_empty() {
            continue;
        }
        let kept = kept_of(item, verdicts.get(i));
        let key = format!("{}/{}", item.account, item.session_id);
        if ledger.sessions.get(&key) != Some(&kept) {
            ledger.sessions.insert(key, kept);
            changed = true;
        }
    }
    let before = ledger.sessions.len();
    ledger.sessions.retain(|_, kept| kept.last_at >= now - KEEP_MS);
    changed || ledger.sessions.len() != before
}

fn load() -> Result<Ledger> {
    let path = state_file(LEDGER);
    match store::read_json(&path)? {
        None => Ok(Ledger::default()),
        Some(value) => serde_json::from_value(value).map_err(|e| Error(format!("{} could not be read ({e}).", tilde(&path.to_string_lossy())))),
    }
}

/// Keep the conversations the history lists now. Written at most every ten minutes while
/// nothing asks for Wrapped, since a working session changes it on every reply.
pub fn keep(items: &[HistoryItem], verdicts: &[Value]) -> Result<()> {
    with_ledger(items, verdicts, false, |_| ())
}

fn with_ledger<T>(items: &[HistoryItem], verdicts: &[Value], write_now: bool, f: impl FnOnce(&Ledger) -> T) -> Result<T> {
    let mut guard = LEDGER_NOW.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if guard.is_none() {
        *guard = Some(Held { ledger: load()?, unsaved: false, written_at: 0 });
    }
    let now_kept = guard.as_mut().expect("loaded");
    let now = now_ms();
    if merge(&mut now_kept.ledger, items, verdicts, now) {
        now_kept.unsaved = true;
    }
    if now_kept.unsaved && (write_now || now - now_kept.written_at >= WRITE_EVERY_MS) {
        let text = serde_json::to_string(&now_kept.ledger).map_err(|e| Error(e.to_string()))?;
        store::locked(|| store::write_text(&state_file(LEDGER), &(text + "\n"), true))?;
        now_kept.unsaved = false;
        now_kept.written_at = now;
    }
    Ok(f(&now_kept.ledger))
}

// ------------------------------------------------------------------------ the year

#[derive(Default)]
struct Project {
    tokens: u64,
    sessions: u32,
    prompts: u32,
    hours: BTreeMap<u64, u64>,
}

/// The year between two hours (hours since 1970, UTC; `from` inclusive, `to` not).
pub fn year(items: &[HistoryItem], verdicts: &[Value], from: i64, to: i64) -> Result<Value> {
    let mut answer = with_ledger(items, verdicts, true, |ledger| figures(ledger, from, to))?;
    let folders: Vec<String> = answer["folders"].as_array().into_iter().flatten().filter_map(|f| f.as_str().map(String::from)).collect();
    answer["git"] = git_year(&folders, from * HOUR_MS, to * HOUR_MS);
    if let Some(map) = answer.as_object_mut() {
        map.remove("folders");
    }
    // The place in Paddock's global AI index, when this computer has joined it.
    let joined = crate::index::status();
    answer["index"] = if joined["joined"] == json!(true) { joined["place"].clone() } else { Value::Null };
    let gh = github::status();
    answer["github"] = if gh["connected"] == json!(true) && gh["figures"].is_object() {
        json!({ "login": gh["login"], "figures": gh["figures"] })
    } else {
        Value::Null
    };
    Ok(answer)
}

fn figures(ledger: &Ledger, from: i64, to: i64) -> Value {
    let inside = |hour: u64| (hour as i64) >= from && (hour as i64) < to;
    let total = |h: &[u64; 5]| h[1] + h[2] + h[3] + h[4];
    let mut hours: BTreeMap<u64, [u64; 3]> = BTreeMap::new();
    let mut accounts = BTreeSet::new();
    let mut tools: BTreeMap<&str, u64> = BTreeMap::new();
    let mut projects: BTreeMap<&str, Project> = BTreeMap::new();
    let mut models: BTreeMap<&str, [u64; 2]> = BTreeMap::new();
    let mut words: BTreeMap<String, u32> = BTreeMap::new();
    let (mut conversations, mut prompts, mut images, mut stuck, mut loops, mut artifacts) = (0u32, 0u32, 0u32, 0u32, 0u32, 0u32);
    let mut longest: Option<&Kept> = None;
    for kept in ledger.sessions.values() {
        let used: Vec<&[u64; 5]> = kept.hours.iter().filter(|h| inside(h[0])).collect();
        if used.is_empty() {
            continue;
        }
        let tokens: u64 = used.iter().map(|h| total(h)).sum();
        for h in &used {
            let sum = hours.entry(h[0]).or_default();
            sum[0] += total(h);
            sum[1] += h[1] + h[2] + h[3];
            sum[2] += h[2];
        }
        accounts.insert(kept.account.as_str());
        *tools.entry(kept.tool.id()).or_default() += tokens;
        if !kept.cwd.is_empty() {
            let project = projects.entry(kept.cwd.as_str()).or_default();
            project.tokens += tokens;
            project.sessions += 1;
            project.prompts += kept.prompts;
            for h in &used {
                *project.hours.entry(h[0]).or_default() += total(h);
            }
        }
        // What is not by the hour counts in the year the conversation was last used in.
        if !inside((kept.last_at / HOUR_MS).max(0) as u64) {
            continue;
        }
        if kept.prompts > 0 {
            conversations += 1;
        }
        prompts += kept.prompts;
        images += kept.images;
        stuck += kept.stuck;
        loops += u32::from(kept.look);
        artifacts += kept.artifacts;
        for (model, t) in &kept.models {
            let sum = models.entry(model.as_str()).or_default();
            sum[0] += t.iter().sum::<u64>();
            sum[1] += t[1];
        }
        for (word, n) in &kept.words {
            *words.entry(word.clone()).or_default() += n;
        }
        if longest.is_none_or(|l| kept.prompts > l.prompts) {
            longest = Some(kept);
        }
    }

    let mut ranked: Vec<(&str, Project)> = projects.into_iter().collect();
    ranked.sort_by(|a, b| b.1.tokens.cmp(&a.1.tokens).then_with(|| a.0.cmp(b.0)));
    let name = |cwd: &str| {
        let shown = tilde(cwd);
        if shown == "~" { "Home".to_string() } else { shown.rsplit(['/', '\\']).find(|p| !p.is_empty()).unwrap_or(&shown).to_string() }
    };
    let shown: Vec<Value> = ranked
        .iter()
        .take(PROJECTS_SHOWN)
        .map(|(cwd, p)| json!({ "name": name(cwd), "path": tilde(cwd), "tokens": p.tokens, "sessions": p.sessions, "prompts": p.prompts }))
        .collect();
    let top_hours: Vec<[u64; 2]> = ranked.first().map(|(_, p)| p.hours.iter().map(|(h, t)| [*h, *t]).collect()).unwrap_or_default();
    let mut models: Vec<(&str, [u64; 2])> = models.into_iter().filter(|(_, t)| t[0] > 0).collect();
    models.sort_by(|a, b| b.1[0].cmp(&a.1[0]).then_with(|| a.0.cmp(b.0)));
    json!({
        "from": from,
        "to": to,
        "since": hours.keys().next().map(|h| *h as i64 * HOUR_MS),
        "keptSince": ledger.since,
        "hours": hours.iter().map(|(h, t)| [*h, t[0], t[1], t[2]]).collect::<Vec<_>>(),
        "accounts": accounts.len(),
        "tools": tools,
        "conversations": conversations,
        "prompts": prompts,
        "projects": shown,
        "projectCount": ranked.len(),
        "topProjectHours": top_hours,
        "models": models.iter().map(|(id, t)| json!({ "id": id, "tokens": t[0], "output": t[1] })).collect::<Vec<_>>(),
        "words": top_words(words, WORDS_SHOWN).into_iter().map(|(word, count)| json!({ "word": word, "count": count })).collect::<Vec<_>>(),
        "images": images,
        "stuck": stuck,
        "loops": loops,
        "artifacts": artifacts,
        "longest": longest.filter(|l| l.prompts > 0).map(|l| json!({ "title": l.title, "prompts": l.prompts })),
        "folders": ranked.iter().map(|(cwd, _)| *cwd).collect::<Vec<_>>(),
    })
}

/// The year as the global AI index takes it (see index.rs): only numbers. `offset` is this
/// computer's distance from UTC in minutes, so its days and hours are its own.
pub fn totals(items: &[HistoryItem], verdicts: &[Value], from: i64, to: i64, offset: i64) -> Result<Value> {
    let year = with_ledger(items, verdicts, false, |ledger| figures(ledger, from, to))?;
    let hours: Vec<[u64; 4]> = serde_json::from_value(year["hours"].clone()).unwrap_or_default();
    let sum = |i: usize| hours.iter().map(|h| h[i]).sum::<u64>();
    let local = |hour: u64| hour as i64 * 3600 + offset * 60;
    let mut days: Vec<i64> = hours.iter().map(|h| local(h[0]).div_euclid(86_400)).collect();
    days.sort_unstable();
    days.dedup();
    let (mut streak, mut run) = (0, 0);
    for (i, day) in days.iter().enumerate() {
        run = if i > 0 && days[i - 1] + 1 == *day { run + 1 } else { 1 };
        streak = streak.max(run);
    }
    let mut clock = [0u64; 24];
    for h in &hours {
        clock[(local(h[0]).rem_euclid(86_400) / 3600) as usize] += h[1];
    }
    let peak = (0..24).max_by_key(|&h| (clock[h], std::cmp::Reverse(h))).unwrap_or(0);
    let model: String = year["models"][0]["id"].as_str().unwrap_or("").chars().filter(|c| c.is_ascii_alphanumeric() || ".-_".contains(*c)).take(64).collect();
    let folders: Vec<String> = year["folders"].as_array().into_iter().flatten().filter_map(|f| f.as_str().map(String::from)).collect();
    let git = git_year(&folders, from * HOUR_MS, to * HOUR_MS);
    Ok(json!({
        "tokens": sum(1),
        "fresh": sum(2),
        "output": sum(3),
        "days": days.len(),
        "streak": streak,
        "peakHour": peak,
        "conversations": year["conversations"],
        "prompts": year["prompts"],
        "projects": year["projectCount"],
        "commits": git["commits"].as_u64().unwrap_or(0),
        "claudeCommits": git["claude"].as_u64().unwrap_or(0),
        "topModel": model,
    }))
}

// ------------------------------------------------------------------------- git

/// One commit, as `git log` with GIT_FORMAT and --shortstat gives it.
#[derive(Debug, PartialEq)]
struct Commit {
    hash: String,
    email: String,
    at: i64,
    /// Claude Code's Co-Authored-By line, or its "Generated with Claude Code" note.
    claude: bool,
    added: u64,
    removed: u64,
}

fn parse_log(out: &str) -> Vec<Commit> {
    let stat = |text: &str, unit: &str| -> u64 {
        text.split(',').find(|part| part.contains(unit)).and_then(|part| part.split_whitespace().next()?.parse().ok()).unwrap_or(0)
    };
    out.split('\x1e')
        .skip(1)
        .filter_map(|chunk| {
            let mut parts = chunk.split('\x1f');
            let hash = parts.next()?.trim().to_string();
            let email = parts.next()?.trim().to_lowercase();
            let at = parts.next()?.trim().parse().ok()?;
            let trailers = parts.next().unwrap_or("").to_lowercase();
            let body = parts.next().unwrap_or("").to_lowercase();
            let shortstat = parts.next().unwrap_or("");
            let claude = trailers.contains("claude") || trailers.contains("noreply@anthropic.com") || (body.contains("generated with") && body.contains("claude code"));
            Some(Commit { hash, email, at, claude, added: stat(shortstat, "insertion"), removed: stat(shortstat, "deletion") })
        })
        .collect()
}

fn git(dir: &Path, args: &[&str]) -> Option<String> {
    let mut cmd = Command::new("git");
    // Reading only: no lock files, no index refresh.
    cmd.env("GIT_OPTIONAL_LOCKS", "0").arg("-C").arg(dir).args(args);
    let out = proc::run(&mut cmd, GIT_TIMEOUT).ok()?;
    out.ok.then_some(out.stdout)
}

static GIT_KEPT: Mutex<Option<(String, i64, Value)>> = Mutex::new(None);

/// Your commits in the git repositories the year's sessions ran in, and which Claude co-wrote.
/// Worktrees of one repository count once. Null when none of the folders is in one.
fn git_year(folders: &[String], from_ms: i64, to_ms: i64) -> Value {
    let key = format!("{from_ms} {to_ms} {}", folders.join("\n"));
    let now = now_ms();
    let mut kept = GIT_KEPT.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some((was, at, value)) = kept.as_ref() {
        if *was == key && now - at < GIT_FRESH_MS {
            return value.clone();
        }
    }
    let value = read_git(folders, from_ms, to_ms);
    *kept = Some((key, now, value.clone()));
    value
}

fn read_git(folders: &[String], from_ms: i64, to_ms: i64) -> Value {
    let home = home();
    let mut repos: Vec<PathBuf> = Vec::new();
    let mut shared = HashSet::new();
    for folder in folders {
        if repos.len() >= REPOS_MAX {
            break;
        }
        let path = Path::new(folder);
        if !path.is_dir() {
            continue;
        }
        let Some(top) = git(path, &["rev-parse", "--show-toplevel"]).map(|t| PathBuf::from(t.trim())) else { continue };
        // A folder above the projects (the home folder kept in git, say) is not one project.
        if top == home {
            continue;
        }
        let common = git(&top, &["rev-parse", "--path-format=absolute", "--git-common-dir"]).map(|c| c.trim().to_string()).unwrap_or_else(|| top.to_string_lossy().into_owned());
        if shared.insert(common) {
            repos.push(top);
        }
    }
    if repos.is_empty() {
        return Value::Null;
    }
    let since = format!("--since={}", ms_to_iso(from_ms));
    let until = format!("--until={}", ms_to_iso(to_ms));
    let mut seen = HashSet::new();
    let mut times: Vec<[i64; 2]> = Vec::new();
    let (mut added, mut removed, mut claude_added, mut claude_removed) = (0u64, 0u64, 0u64, 0u64);
    let mut per_repo: Vec<(String, u32, u32)> = Vec::new();
    for top in &repos {
        let me = git(top, &["config", "user.email"]).map(|e| e.trim().to_lowercase()).filter(|e| !e.is_empty());
        let Some(out) = git(top, &["log", "--all", "--no-merges", &since, &until, GIT_FORMAT, "--shortstat"]) else { continue };
        let (mut mine, mut with_claude) = (0u32, 0u32);
        for commit in parse_log(&out) {
            if !seen.insert(commit.hash.clone()) || me.as_ref().is_some_and(|me| *me != commit.email) || commit.at * 1000 < from_ms || commit.at * 1000 >= to_ms {
                continue;
            }
            mine += 1;
            added += commit.added;
            removed += commit.removed;
            if commit.claude {
                with_claude += 1;
                claude_added += commit.added;
                claude_removed += commit.removed;
            }
            times.push([commit.at, i64::from(commit.claude)]);
        }
        if mine > 0 {
            let name = top.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            per_repo.push((name, mine, with_claude));
        }
    }
    times.sort_unstable();
    per_repo.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    let claude = times.iter().filter(|t| t[1] == 1).count();
    json!({
        "commits": times.len(),
        "claude": claude,
        "added": added,
        "removed": removed,
        "claudeAdded": claude_added,
        "claudeRemoved": claude_removed,
        "repos": per_repo.len(),
        "top": per_repo.iter().take(6).map(|(name, commits, claude)| json!({ "name": name, "commits": commits, "claude": claude })).collect::<Vec<_>>(),
        // [seconds since 1970, 1 when Claude co-wrote it], for the page's own days and months.
        "times": times,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loops::Work;

    #[test]
    fn counts_typed_words_only() {
        let mut counting = BTreeMap::new();
        let images = note_words(&mut counting, "Fix the login bug in ~/work/app/login.ts, then commit and push. [Image #1] [Image #2] commit!");
        assert_eq!(images, 2);
        assert_eq!(counting.get("commit"), Some(&2));
        assert_eq!(counting.get("login"), Some(&1));
        assert_eq!(counting.get("the"), None, "stop words");
        assert!(!counting.keys().any(|w| w.contains('/') || w.contains('.')), "paths and files: {counting:?}");
        assert_eq!(counting.get("image"), None);
        let mut summary = BTreeMap::new();
        note_words(&mut summary, "This session is being continued from a previous conversation that ran out of context.");
        assert!(summary.is_empty(), "the compaction summary is not typed");
        assert_eq!(top_words([("b".into(), 2), ("a".into(), 2), ("c".into(), 5)].into(), 2), vec![("c".into(), 5), ("a".into(), 2)]);
    }

    #[test]
    fn reads_git_log() {
        let out = "\x1eaaa\x1fMe@Example.com\x1f1767225600\x1fClaude Opus 5.5 <noreply@anthropic.com>\x1fFix it\n\x1f\n 2 files changed, 10 insertions(+), 3 deletions(-)\n\
                   \x1ebbb\x1fme@example.com\x1f1767312000\x1f\x1fAdd docs\n\nGenerated with [Claude Code](https://claude.com/claude-code)\n\x1f\n 1 file changed, 4 insertions(+)\n\
                   \x1eccc\x1fme@example.com\x1f1767398400\x1f\x1fBy hand\n\x1f\n";
        let commits = parse_log(out);
        assert_eq!(commits.len(), 3);
        assert_eq!(commits[0], Commit { hash: "aaa".into(), email: "me@example.com".into(), at: 1767225600, claude: true, added: 10, removed: 3 });
        assert!(commits[1].claude, "the note in the message counts too");
        assert_eq!((commits[1].added, commits[1].removed), (4, 0));
        assert!(!commits[2].claude);
        assert_eq!((commits[2].added, commits[2].removed), (0, 0), "no --shortstat for an empty commit");
    }

    fn item(account: &str, id: &str, cwd: &str, hours: &[(i64, u64)], prompts: u32, last_at: i64) -> HistoryItem {
        HistoryItem {
            account: account.into(),
            session_id: id.into(),
            title: format!("title {id}"),
            cwd: cwd.into(),
            prompts,
            last_activity: last_at,
            hours: hours.iter().map(|(h, out)| (*h, Tokens { input: 1, output: *out, cache_write: 0, cache_read: 10 })).collect(),
            models: [("claude-opus-5-5".to_string(), Tokens { output: hours.iter().map(|(_, o)| o).sum(), ..Tokens::default() })].into(),
            words: vec![("commit".into(), prompts), ("push".into(), 1)],
            work: Work { still_prompts: 1, ..Work::default() },
            ..HistoryItem::default()
        }
    }

    #[test]
    fn keeps_conversations_after_their_transcripts_are_gone() {
        // 2026-01-01 is hour 490896 and 2027-01-01 hour 499656; hour 470000 is in 2023.
        let now = 491_900 * HOUR_MS;
        let mut ledger = Ledger::default();
        let a = item("work", "a", "/work/app", &[(491_700, 100), (491_701, 50)], 3, 491_701 * HOUR_MS);
        let b = item("home", "b", "/work/app", &[(491_800, 7)], 2, 491_800 * HOUR_MS);
        let old = item("work", "old", "/work/old", &[(470_000, 9)], 1, 470_000 * HOUR_MS);
        assert!(merge(&mut ledger, &[a.clone(), b.clone(), old], &[json!({ "look": true })], now));
        assert_eq!(ledger.sessions.len(), 2, "kept only while it may be in this year's or last year's Wrapped");
        assert!(!merge(&mut ledger, &[a.clone(), b.clone()], &[json!({ "look": true })], now), "nothing new");
        // The transcript of "a" is deleted: it is no longer in the history, and is still kept.
        assert!(!merge(&mut ledger, std::slice::from_ref(&b), &[], now));
        assert_eq!(ledger.sessions.len(), 2);

        let year = figures(&ledger, 490_896, 499_656);
        assert_eq!(year["conversations"], 2);
        assert_eq!(year["prompts"], 5);
        assert_eq!(year["accounts"], 2);
        assert_eq!(year["projectCount"], 1);
        assert_eq!(year["projects"][0]["name"], "app");
        assert_eq!(year["projects"][0]["sessions"], 2);
        assert_eq!(year["projects"][0]["tokens"], 111 + 61 + 18);
        assert_eq!(year["hours"][0], json!([491_700, 111, 101, 100]), "[hour, all, without cache reads, output]");
        assert_eq!(year["loops"], 1);
        assert_eq!(year["stuck"], 2);
        assert_eq!(year["words"][0], json!({ "word": "commit", "count": 5 }));
        assert_eq!(year["longest"], json!({ "title": "title a", "prompts": 3 }));
        assert_eq!(year["models"][0], json!({ "id": "claude-opus-5-5", "tokens": 157, "output": 157 }));
        assert_eq!(year["since"], json!(491_700 * HOUR_MS));

        let last_year = figures(&ledger, 482_136, 490_896);
        assert_eq!(last_year["conversations"], 0);
        assert_eq!(last_year["hours"], json!([]));
    }
}
