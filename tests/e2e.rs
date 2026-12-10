//! End-to-end tests: the real program against a fake `claude`, in a temporary
//! home folder. They run the same way on Mac, Linux and Windows.

use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Value};

const EXE: &str = env!("CARGO_BIN_EXE_paddock");
const FAKE_CLAUDE: &str = env!("CARGO_BIN_EXE_fake-claude");

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_millis() as i64
}

/// Start a program that was copied into place a moment ago. On Linux, a process
/// another test starts during the copy holds the new file open for writing until
/// it runs its own program, and until then starting this one fails with "Text file
/// busy". That passes in moments, so try again for a while.
fn spawn_copied(cmd: &mut Command) -> Child {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match cmd.spawn() {
            Err(e) if e.kind() == std::io::ErrorKind::ExecutableFileBusy && Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            other => return other.unwrap(),
        }
    }
}

/// The same for running a just-copied program to its end.
fn output_copied(cmd: &mut Command) -> Output {
    let deadline = Instant::now() + Duration::from_secs(2);
    loop {
        match cmd.output() {
            Err(e) if e.kind() == std::io::ErrorKind::ExecutableFileBusy && Instant::now() < deadline => thread::sleep(Duration::from_millis(20)),
            other => return other.unwrap(),
        }
    }
}

/// A process that plays a running Claude session; ended when dropped.
///
/// A background thread waits on it, the way a shell does for a real session,
/// so that once it exits it is really gone rather than left as a zombie.
struct StandIn {
    pid: u32,
    exited: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    reaper: Option<thread::JoinHandle<()>>,
}

impl StandIn {
    fn start() -> StandIn {
        let mut child: Child = Command::new(FAKE_CLAUDE).arg("sleep").stdin(Stdio::null()).stdout(Stdio::null()).spawn().unwrap();
        let pid = child.id();
        let (exited, stop) = (Arc::new(AtomicBool::new(false)), Arc::new(AtomicBool::new(false)));
        let (exited_flag, stop_flag) = (exited.clone(), stop.clone());
        let reaper = thread::spawn(move || loop {
            if child.try_wait().unwrap().is_some() {
                break exited_flag.store(true, Ordering::SeqCst);
            }
            if stop_flag.load(Ordering::SeqCst) {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
            thread::sleep(Duration::from_millis(20));
        });
        StandIn { pid, exited, stop, reaper: Some(reaper) }
    }

    fn pid(&self) -> u32 {
        self.pid
    }

    fn exited_within(&mut self, seconds: u64) -> bool {
        let deadline = Instant::now() + Duration::from_secs(seconds);
        while Instant::now() < deadline {
            if self.exited.load(Ordering::SeqCst) {
                return true;
            }
            thread::sleep(Duration::from_millis(50));
        }
        false
    }

    /// Start time in the form Claude Code records as `procStart`.
    fn proc_start(&self) -> String {
        if cfg!(windows) {
            return String::new();
        }
        let out = Command::new("ps")
            .args(["-o", "lstart=", "-p", &self.pid().to_string()])
            .env("LC_ALL", "C")
            .env("TZ", "UTC")
            .output()
            .unwrap();
        String::from_utf8_lossy(&out.stdout).split_whitespace().collect::<Vec<_>>().join(" ")
    }
}

impl Drop for StandIn {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(reaper) = self.reaper.take() {
            let _ = reaper.join();
        }
    }
}

/// A temporary machine: home folder, state folder, and a PATH with the fake claude.
struct Machine {
    root: PathBuf,
    home: PathBuf,
    state: PathBuf,
    port: u16,
    before: BTreeMap<String, u64>,
}

impl Machine {
    fn new(name: &str, port: u16) -> Machine {
        let root = std::env::temp_dir().join(format!("paddock-e2e-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let home = root.join("home");
        let bin = root.join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::create_dir_all(home.join(".claude").join("projects")).unwrap();
        fs::create_dir_all(home.join(".claude-work").join("projects")).unwrap();
        fs::create_dir_all(home.join(".claude-work").join("sessions")).unwrap();
        fs::copy(FAKE_CLAUDE, bin.join(if cfg!(windows) { "claude.exe" } else { "claude" })).unwrap();
        Machine { state: root.join("state"), root, home, port, before: BTreeMap::new() }
    }

    fn account(&self, name: &str) -> PathBuf {
        self.home.join(if name == "default" { ".claude".to_string() } else { format!(".claude-{name}") })
    }

    fn agents(&self, account: &str, sessions: Value) {
        fs::write(self.account(account).join("fake-agents.json"), sessions.to_string()).unwrap();
    }

    fn log(&self) -> String {
        fs::read_to_string(self.root.join("claude-calls.log")).unwrap_or_default()
    }

    fn command(&self, args: &[&str]) -> Command {
        self.command_at(Path::new(EXE), args)
    }

    /// The same, running a copy of the program from somewhere else.
    fn command_at(&self, exe: &Path, args: &[&str]) -> Command {
        let mut cmd = Command::new(exe);
        cmd.args(args);
        for (key, _) in std::env::vars_os() {
            if key.to_string_lossy().to_uppercase().starts_with("CLAUDE") {
                cmd.env_remove(key);
            }
        }
        // Without folders that hold a paddock program: on Windows cargo puts the
        // one it built on PATH, where it looks like the command is already taken.
        let mut path = vec![self.root.join("bin")];
        let program = format!("paddock{}", std::env::consts::EXE_SUFFIX);
        path.extend(std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).filter(|dir| !dir.join(&program).exists()));
        cmd.env("PATH", std::env::join_paths(path).unwrap())
            .env("HOME", &self.home)
            .env("USERPROFILE", &self.home)
            .env("APPDATA", self.root.join("appdata"))
            .env("LOCALAPPDATA", self.root.join("localappdata"))
            .env("SHELL", "/bin/zsh")
            .env("PADDOCK_HOME", &self.state)
            .env("PADDOCK_PORT", self.port.to_string())
            .env("PADDOCK_SKIP_PATH", "1")
            .env("FAKE_CLAUDE_LOG", self.root.join("claude-calls.log"))
            // Never ask GitHub from a test: a port nothing listens on fails at once.
            .env("PADDOCK_UPDATE_BASE", "http://127.0.0.1:9")
            .env("PADDOCK_GITHUB_BASE", "http://127.0.0.1:9")
            .env("PADDOCK_INDEX_BASE", "http://127.0.0.1:9")
            .current_dir(&self.home);
        cmd
    }

    /// Where the installer would put the program in this home.
    fn installed(&self) -> PathBuf {
        if cfg!(windows) {
            self.root.join("localappdata").join("paddock").join("paddock.exe")
        } else {
            self.home.join(".local").join("share").join("paddock").join("paddock")
        }
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(args).stdin(Stdio::null()).output().unwrap()
    }

    /// Start the web app without a browser. If it doesn't start, say why: what the command said,
    /// and the server's own log (a port in use, a timeout, a program the system called busy).
    #[track_caller]
    fn start(&self) -> Output {
        let out = self.run(&["--no-open"]);
        assert!(out.status.success(), "paddock --no-open failed:\n{}\n--- ui.log ---\n{}", text(&out), self.server_log());
        out
    }

    /// The server's log, for a failure message: everything a started server wrote.
    fn server_log(&self) -> String {
        fs::read_to_string(self.state.join("ui.log")).unwrap_or_else(|e| format!("(no ui.log: {e})"))
    }

    /// Run with `answers` typed on stdin.
    fn run_answering(&self, args: &[&str], answers: &str) -> Output {
        let mut child = self.command(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn().unwrap();
        child.stdin.take().unwrap().write_all(answers.as_bytes()).unwrap();
        child.wait_with_output().unwrap()
    }

    fn json(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        assert!(out.status.success(), "{args:?} failed: {}", text(&out));
        serde_json::from_slice(&out.stdout).unwrap_or_else(|e| panic!("{args:?} did not print JSON ({e}): {}", text(&out)))
    }

    /// Every file under the account folders, with its size.
    fn account_files(&self) -> BTreeMap<String, u64> {
        fn walk(dir: &Path, into: &mut BTreeMap<String, u64>) {
            for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
                let path = entry.path();
                if path.is_dir() {
                    walk(&path, into);
                } else {
                    into.insert(path.to_string_lossy().into_owned(), fs::metadata(&path).map(|m| m.len()).unwrap_or(0));
                }
            }
        }
        let mut files = BTreeMap::new();
        for entry in fs::read_dir(&self.home).into_iter().flatten().flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name.starts_with(".claude") || name.starts_with(".codex") {
                walk(&entry.path(), &mut files);
            }
        }
        files
    }

    /// Call once the fixtures are in place; `Drop` then checks nothing under
    /// an account folder was removed or changed.
    fn seal(&mut self) {
        self.before = self.account_files();
    }

    fn http(&self, request: &str) -> (u16, String) {
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut raw = String::new();
        let _ = stream.read_to_string(&mut raw);
        let status = raw.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
        (status, raw.split_once("\r\n\r\n").map(|(_, body)| body.to_string()).unwrap_or_default())
    }

    fn get(&self, path: &str, token: Option<&str>, host: Option<&str>) -> (u16, String) {
        let host = host.map(String::from).unwrap_or_else(|| format!("127.0.0.1:{}", self.port));
        let token = token.map(|t| format!("X-CC-Token: {t}\r\n")).unwrap_or_default();
        self.http(&format!("GET {path} HTTP/1.1\r\nHost: {host}\r\n{token}Connection: close\r\n\r\n"))
    }

    fn post(&self, path: &str, token: &str, extra_headers: &str, body: &str) -> (u16, String) {
        self.http(&format!(
            "POST {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nX-CC-Token: {token}\r\n{extra_headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            self.port,
            body.len()
        ))
    }

    fn token(&self) -> String {
        fs::read_to_string(self.state.join("ui-token")).unwrap().trim().to_string()
    }

    fn server_running(&self) -> bool {
        TcpStream::connect(("127.0.0.1", self.port)).is_ok()
    }
}

impl Drop for Machine {
    fn drop(&mut self) {
        if self.server_running() {
            let _ = self.run(&["stop"]);
        }
        if !thread::panicking() && !self.before.is_empty() {
            let after = self.account_files();
            for (path, size) in &self.before {
                assert_eq!(after.get(path), Some(size), "{path} was removed or changed under an account folder");
            }
            assert_eq!(after.len(), self.before.len(), "files were added under an account folder: {after:?}");
        }
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn text(out: &Output) -> String {
    format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr))
}

fn find<'a>(list: &'a Value, id: &str) -> &'a Value {
    list.as_array().unwrap().iter().find(|s| s["id"] == id).unwrap_or_else(|| panic!("no session {id} in {list}"))
}

fn background(id: &str, state: &str, pid: Option<u32>) -> Value {
    let mut value = json!({
        "id": id, "kind": "background", "state": state, "name": format!("job {id}"),
        "cwd": "/work/app", "sessionId": format!("{id}-0000-0000-0000-000000000000"), "startedAt": now_ms(),
    });
    if let Some(pid) = pid {
        value["pid"] = json!(pid);
    }
    value
}

/// An interactive session backed by a stand-in process, with its record on disk.
fn interactive(machine: &Machine, account: &str, session_id: &str, stand_in: &StandIn, proc_start: Option<&str>, started_at: i64) -> Value {
    let record = json!({
        "pid": stand_in.pid(), "sessionId": session_id, "cwd": "/work/app", "startedAt": started_at,
        "procStart": proc_start.map(String::from).unwrap_or_else(|| stand_in.proc_start()),
        "kind": "interactive", "name": "terminal one", "status": "idle", "updatedAt": started_at,
    });
    fs::write(machine.account(account).join("sessions").join(format!("{}.json", stand_in.pid())), record.to_string()).unwrap();
    json!({
        "pid": stand_in.pid(), "kind": "interactive", "status": "idle", "name": "terminal one",
        "cwd": "/work/app", "sessionId": session_id, "startedAt": started_at,
    })
}

#[test]
fn lists_sessions_across_accounts() {
    let mut m = Machine::new("list", 47801);
    let stand_in = StandIn::start();
    m.agents("default", json!([background("aaaa1111", "done", None)]));
    let live = interactive(&m, "work", "bbbb2222-1111-1111-1111-111111111111", &stand_in, None, now_ms());
    m.agents("work", json!([live, background("cccc3333", "blocked", None), background("dddd4444", "stopped", None)]));
    m.seal();

    let all = m.json(&["list", "--all", "--json"]);
    assert_eq!(all.as_array().unwrap().len(), 4);
    assert_eq!(find(&all, "aaaa1111")["account"], "default");
    assert_eq!(find(&all, "aaaa1111")["status"], "done");
    assert_eq!(find(&all, "bbbb2222")["status"], "idle");
    assert_eq!(find(&all, "bbbb2222")["live"], true);
    assert_eq!(find(&all, "bbbb2222")["key"], "work:bbbb2222");
    assert_eq!(find(&all, "cccc3333")["status"], "blocked");
    assert_eq!(find(&all, "dddd4444")["status"], "closed");
    assert_eq!(find(&all, "dddd4444")["open"], false);

    // Only open sessions by default; filters work.
    assert_eq!(m.json(&["list", "--json"]).as_array().unwrap().len(), 3);
    assert_eq!(m.json(&["list", "--json", "--account", "default"]).as_array().unwrap().len(), 1);
    assert_eq!(m.json(&["list", "--closed", "--json"]).as_array().unwrap().len(), 1);

    // The default account must run with the variable unset; the others with their folder.
    let log = m.log();
    assert!(log.contains("agents --json --all\tCLAUDE_CONFIG_DIR=<unset>"), "{log}");
    assert!(log.contains(&format!("agents --json --all\tCLAUDE_CONFIG_DIR={}", m.account("work").display())), "{log}");
}

#[test]
fn closes_a_background_session() {
    let mut m = Machine::new("close-bg", 47802);
    let mut stand_in = StandIn::start();
    m.agents("work", json!([background("eeee5555", "working", Some(stand_in.pid()))]));
    m.seal();

    let out = m.run(&["close", "work:eeee5555", "--yes"]);
    assert!(out.status.success(), "{}", text(&out));
    assert!(stand_in.exited_within(5), "claude stop should have ended it: {}", text(&out));
    assert!(m.log().contains("stop eeee5555"));

    // Claude Code would now report it without a pid; the tool's ledger marks it closed.
    m.agents("work", json!([background("eeee5555", "done", None)]));
    m.seal();
    let closed = m.json(&["list", "--closed", "--json"]);
    assert_eq!(find(&closed, "eeee5555")["status"], "closed");
    assert!(m.state.join("closed.json").exists());
}

#[test]
fn closes_an_interactive_session_only_after_yes() {
    let mut m = Machine::new("close-int", 47803);
    let mut stand_in = StandIn::start();
    let session = interactive(&m, "work", "ffff6666-1111-1111-1111-111111111111", &stand_in, None, now_ms());
    m.agents("work", json!([session]));
    m.seal();

    let declined = m.run_answering(&["close", "ffff6666", "--yes"], "n\n");
    assert!(text(&declined).contains("Close terminal one"), "interactive sessions are always asked about: {}", text(&declined));
    assert!(!stand_in.exited_within(1), "answering no must leave it running");

    let accepted = m.run_answering(&["close", "ffff6666"], "y\n");
    assert!(accepted.status.success(), "{}", text(&accepted));
    assert!(stand_in.exited_within(5), "{}", text(&accepted));

    // Its record is gone from `claude agents`; the ledger keeps it listed as closed.
    m.agents("work", json!([]));
    m.seal();
    let closed = m.json(&["list", "--closed", "--json"]);
    assert_eq!(find(&closed, "ffff6666")["kind"], "interactive");
    assert_eq!(find(&closed, "ffff6666")["status"], "closed");
}

#[test]
fn refuses_a_reused_pid() {
    let mut m = Machine::new("reused", 47804);
    let mut stand_in = StandIn::start();
    // The record describes a process that started an hour before this one existed.
    let session = interactive(&m, "work", "abab7777-1111-1111-1111-111111111111", &stand_in, Some("Thu Jan 1 00:00:00 1970"), now_ms() - 3_600_000);
    m.agents("work", json!([session]));
    m.seal();

    let out = m.run_answering(&["close", "abab7777"], "y\n");
    assert!(!out.status.success(), "{}", text(&out));
    assert!(text(&out).contains("reused"), "{}", text(&out));
    assert!(!stand_in.exited_within(1), "a process that is not the session must be left alone");
    assert!(!m.state.join("closed.json").exists(), "nothing may be marked closed");
}

#[test]
fn listing_never_ends_a_process() {
    let mut m = Machine::new("alive", 47805);
    let mut stand_in = StandIn::start();
    let session = interactive(&m, "work", "cdcd8888-1111-1111-1111-111111111111", &stand_in, None, now_ms());
    m.agents("work", json!([session, background("efef9999", "working", Some(stand_in.pid()))]));
    m.seal();
    for _ in 0..3 {
        assert_eq!(find(&m.json(&["list", "--json"]), "cdcd8888")["live"], true);
    }
    assert!(!stand_in.exited_within(1), "checking whether a process is alive must not end it");
}

#[test]
fn account_lifecycle_keeps_folders() {
    let mut m = Machine::new("accounts", 47806);
    m.seal();

    let listed = text(&m.run(&["account", "list"]));
    assert!(listed.contains("default") && listed.contains("work"), "{listed}");

    let added = m.run(&["account", "add", "scratch", "--no-login"]);
    assert!(added.status.success(), "{}", text(&added));
    assert!(m.account("scratch").is_dir());
    m.seal();

    assert!(!m.run(&["account", "add", "work", "--no-login"]).status.success(), "duplicate names are refused");
    assert!(!m.run(&["account", "add", "Bad Name", "--no-login"]).status.success());
    assert!(!m.run(&["account", "add", "x", "--alias", "claude", "--no-login"]).status.success());

    let renamed = m.run(&["account", "rename", "scratch", "demo"]);
    assert!(renamed.status.success(), "{}", text(&renamed));
    assert!(m.account("scratch").is_dir() && !m.account("demo").exists(), "renaming must not move the folder");
    let registry: Value = serde_json::from_str(&fs::read_to_string(m.state.join("accounts.json")).unwrap()).unwrap();
    let demo = registry["accounts"].as_array().unwrap().iter().find(|a| a["name"] == "demo").unwrap();
    assert_eq!(demo["alias"], "claude-demo");
    if cfg!(windows) {
        let bin = m.root.join("localappdata").join("paddock").join("bin");
        assert!(bin.join("claude-demo.cmd").exists() && !bin.join("claude-scratch.cmd").exists());
    } else {
        let aliases = fs::read_to_string(m.state.join("aliases.sh")).unwrap();
        assert!(aliases.contains("alias claude-demo=") && !aliases.contains("alias claude-scratch="), "{aliases}");
        assert!(aliases.contains("alias claude-work="));
    }

    assert!(m.run(&["account", "remove", "demo", "--yes"]).status.success());
    assert!(m.account("scratch").is_dir(), "removing an account must leave its folder");
    assert!(!text(&m.run(&["account", "list"])).contains("demo"));
    assert!(text(&m.run(&["account", "list", "--removed"])).contains("demo"));
    assert!(m.state.join("accounts.json.bak").exists(), "the previous registry is kept");

    assert!(m.run(&["account", "restore", "demo"]).status.success());
    assert!(text(&m.run(&["account", "list"])).contains("demo"));
}

#[test]
fn history_lists_saved_conversations() {
    let mut m = Machine::new("history", 47807);
    let project = m.account("work").join("projects").join("-work-app");
    fs::create_dir_all(project.join("subagents")).unwrap();
    let transcript = [
        r#"{"type":"user","cwd":"/work/app","timestamp":"2026-11-10T06:20:00.000Z","message":{"role":"user","content":"fix the login bug"}}"#,
        r#"{"type":"ai-title","aiTitle":"Login bug fix","sessionId":"x"}"#,
        r#"{"type":"user","message":{"role":"user","content":"now add a test"}}"#,
        r#"{"type":"frame-link","sessionId":"x","path":"/tmp/report.html","frameUrl":"https://claude.ai/artifact/AbCd1234","title":"Login report","artifactCount":1,"timestamp":"2026-11-10T06:25:00.000Z"}"#,
    ];
    fs::write(project.join("11112222-3333-4444-5555-666677778888.jsonl"), transcript.join("\n")).unwrap();
    fs::write(project.join("subagents").join("agent-1.jsonl"), transcript.join("\n")).unwrap();
    m.seal();

    let items = m.json(&["history", "--json"]);
    let items = items.as_array().unwrap();
    assert_eq!(items.len(), 1, "sub-agent transcripts are not sessions");
    assert_eq!(items[0]["title"], "Login bug fix");
    assert_eq!(items[0]["account"], "work");
    assert_eq!(items[0]["cwd"], "/work/app");
    assert_eq!(items[0]["prompts"], 2);
    assert_eq!(items[0]["firstPrompt"], "fix the login bug");
    assert_eq!(items[0]["artifacts"].as_array().unwrap().len(), 1);
    assert_eq!(items[0]["artifacts"][0]["url"], "https://claude.ai/artifact/AbCd1234");
    assert_eq!(items[0]["artifacts"][0]["title"], "Login report");
    // Second run comes from the cache and says the same.
    let again = m.json(&["history", "--json"]);
    assert_eq!(again[0]["title"], "Login bug fix");
    assert_eq!(again[0]["artifacts"][0]["title"], "Login report");

    let by_date = text(&m.run(&["history", "--by-date"]));
    assert!(by_date.contains("1 artifact") && by_date.contains("/work/app") && by_date.contains("Login bug fix"), "{by_date}");
}

#[test]
fn codex_sessions_beside_claude_code() {
    let mut m = Machine::new("codex", 47820);
    let codex = m.home.join(".codex");
    let day = codex.join("sessions").join("2026").join("11").join("17");
    fs::create_dir_all(&day).unwrap();
    let project = m.root.join("app");
    fs::create_dir_all(&project).unwrap();
    let id = "01a1f000-1234-7abc-8def-0123456789ab";
    let rollout = day.join(format!("rollout-2026-11-17T10-00-00-{id}.jsonl"));
    let lines = [
        json!({"timestamp": "2026-11-17T09:00:00.000Z", "type": "session_meta", "payload": {"id": id, "cwd": project, "timestamp": "2026-11-17T09:00:00.000Z"}}),
        json!({"timestamp": "2026-11-17T09:00:01.000Z", "type": "turn_context", "payload": {"cwd": project, "model": "gpt-6"}}),
        json!({"timestamp": "2026-11-17T09:00:01.000Z", "type": "response_item", "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "make the tests pass"}]}}),
        json!({"timestamp": "2026-11-17T09:00:02.000Z", "type": "event_msg", "payload": {"type": "task_started"}}),
        json!({"timestamp": "2026-11-17T09:00:09.000Z", "type": "event_msg", "payload": {"type": "token_count", "info": {"total_token_usage": {"input_tokens": 1000, "cached_input_tokens": 600, "output_tokens": 50}}}}),
    ];
    fs::write(&rollout, lines.iter().map(Value::to_string).collect::<Vec<_>>().join("\n") + "\n").unwrap();
    fs::write(codex.join("session_index.jsonl"), json!({"id": id, "thread_name": "Make the tests pass"}).to_string() + "\n").unwrap();
    // {"email":"me@example.com","https://api.openai.com/auth":{"chatgpt_plan_type":"plus"}}, as Codex keeps it.
    let claims = "eyJlbWFpbCI6Im1lQGV4YW1wbGUuY29tIiwiaHR0cHM6Ly9hcGkub3BlbmFpLmNvbS9hdXRoIjp7ImNoYXRncHRfcGxhbl90eXBlIjoicGx1cyJ9fQ";
    fs::write(codex.join("auth.json"), json!({"auth_mode": "chatgpt", "tokens": {"id_token": format!("x.{claims}.sig")}}).to_string()).unwrap();
    m.seal();

    // A first run registers ~/.codex beside the Claude Code folders.
    let accounts = text(&m.run(&["account", "list"]));
    assert!(accounts.contains("codex") && accounts.contains("Codex") && accounts.contains("me@example.com"), "{accounts}");
    assert!(accounts.contains("default") && accounts.contains("work"), "{accounts}");

    let items = m.json(&["history", "--json"]);
    let item = items.as_array().unwrap().iter().find(|i| i["account"] == "codex").expect("the Codex conversation is listed");
    assert_eq!(item["tool"], "codex");
    assert_eq!(item["title"], "Make the tests pass");
    assert_eq!(item["id"], "456789ab", "short ids come from the random end of Codex's ids");
    assert_eq!(item["prompts"], 1);
    assert_eq!(item["tokens"]["cacheRead"], 600);

    // A running Codex session is found by the conversation it holds open, and can be closed.
    if cfg!(unix) {
        let program = m.root.join("bin").join("codex");
        fs::copy(FAKE_CLAUDE, &program).unwrap();
        let mut holder = spawn_copied(Command::new(&program).arg("hold").arg(&rollout).current_dir(&project).stdin(Stdio::null()));
        let pid = holder.id();
        // Waited on as a shell would, so once it exits it is gone rather than left a zombie.
        let ended = Arc::new(AtomicBool::new(false));
        let reaper = {
            let ended = ended.clone();
            thread::spawn(move || {
                let deadline = Instant::now() + Duration::from_secs(30);
                while holder.try_wait().unwrap().is_none() && Instant::now() < deadline {
                    thread::sleep(Duration::from_millis(20));
                }
                let _ = holder.kill();
                let _ = holder.wait();
                ended.store(true, Ordering::SeqCst);
            })
        };
        // A program copied a moment ago can take a while to start (macOS checks it first).
        let deadline = Instant::now() + Duration::from_secs(10);
        let mut listed = m.json(&["list", "--json"]);
        while listed.as_array().is_some_and(|l| l.is_empty()) && Instant::now() < deadline {
            thread::sleep(Duration::from_millis(200));
            listed = m.json(&["list", "--json"]);
        }
        let sess = find(&listed, "456789ab");
        assert_eq!((sess["tool"].as_str(), sess["status"].as_str()), (Some("codex"), Some("working")), "{sess}");
        assert_eq!(sess["name"], "Make the tests pass");
        assert_eq!(sess["pid"], pid);
        assert!(sess["resumeCommand"].as_str().unwrap().ends_with(&format!("codex resume {id}")), "{sess}");

        let closed = m.run_answering(&["close", "codex:456789ab"], "y\n");
        assert!(closed.status.success(), "{}", text(&closed));
        reaper.join().unwrap();
        assert!(ended.load(Ordering::SeqCst), "{}", text(&closed));
        assert_eq!(find(&m.json(&["list", "--closed", "--json"]), "456789ab")["status"], "closed");
    }
}

#[test]
fn rename_is_kept_outside_account_folders() {
    let mut m = Machine::new("rename", 47811);
    let project = m.account("work").join("projects").join("-work-app");
    fs::create_dir_all(&project).unwrap();
    let session_id = "aaaa0002-3333-4444-5555-666677778888";
    let transcript = [
        r#"{"type":"user","cwd":"/work/app","timestamp":"2026-11-10T06:20:00.000Z","message":{"role":"user","content":"fix the login bug"}}"#,
        r#"{"type":"ai-title","aiTitle":"Login bug fix","sessionId":"x"}"#,
    ];
    fs::write(project.join(format!("{session_id}.jsonl")), transcript.join("\n")).unwrap();
    let mut job = background("aaaa0002", "done", None);
    job["sessionId"] = json!(session_id);
    m.agents("work", json!([job]));
    m.seal();

    let title = |m: &Machine| m.json(&["history", "--json"])[0]["title"].clone();
    let renamed = m.run(&["rename", "work:aaaa0002", "Auth", "  rework "]);
    assert!(renamed.status.success(), "{}", text(&renamed));
    assert_eq!(title(&m), "Auth rework");
    assert_eq!(m.json(&["history", "--json"])[0]["renamed"], true);
    // The session it belongs to goes by the same name.
    assert_eq!(find(&m.json(&["list", "--all", "--json"]), "aaaa0002")["name"], "Auth rework");

    assert!(!m.run(&["rename", "work:aaaa0002"]).status.success(), "a rename needs a name or --reset");
    assert!(!m.run(&["rename", "work:ffff9999", "x"]).status.success(), "no such session");
    assert!(m.run(&["rename", "work:aaaa0002", "--reset"]).status.success());
    assert_eq!(title(&m), "Login bug fix");
    assert_eq!(find(&m.json(&["list", "--all", "--json"]), "aaaa0002")["name"], "job aaaa0002");

    // The page renames through the server.
    m.start();
    let token = m.token();
    let json = "Content-Type: application/json\r\n";
    let body = json!({ "account": "work", "sessionId": session_id, "title": "From the page" }).to_string();
    assert_eq!(m.post("/api/sessions/rename", &token, json, &body).0, 200);
    assert_eq!(title(&m), "From the page");
    let (_, state) = m.get("/api/state", Some(&token), None);
    assert!(state.contains("From the page"), "the session list shows the new name: {state}");
    let unknown = json!({ "account": "work", "sessionId": "nope", "title": "x" }).to_string();
    assert_eq!(m.post("/api/sessions/rename", &token, json, &unknown).0, 400);
    let reset = json!({ "account": "work", "sessionId": session_id, "title": "" }).to_string();
    assert_eq!(m.post("/api/sessions/rename", &token, json, &reset).0, 200);
    assert_eq!(title(&m), "Login bug fix");
}

#[test]
fn pins_and_colours_are_kept_outside_account_folders() {
    let mut m = Machine::new("pins", 47812);
    let project = m.account("work").join("projects").join("-work-app");
    fs::create_dir_all(&project).unwrap();
    let session_id = "aaaa0003-3333-4444-5555-666677778888";
    let transcript = [
        r#"{"type":"user","cwd":"/work/app","timestamp":"2026-11-10T06:20:00.000Z","message":{"role":"user","content":"fix the login bug"}}"#,
        r#"{"type":"user","message":{"role":"user","content":"now the token refresh"}}"#,
    ];
    fs::write(project.join(format!("{session_id}.jsonl")), transcript.join("\n")).unwrap();
    let mut job = background("aaaa0003", "done", None);
    job["sessionId"] = json!(session_id);
    m.agents("work", json!([job]));
    m.seal();

    m.start();
    let token = m.token();
    let pin = |body: Value| m.post("/api/pins", &token, "Content-Type: application/json\r\n", &body.to_string()).0;
    let read = |path: &str| -> Value { serde_json::from_str(&m.get(path, Some(&token), None).1).unwrap() };

    assert_eq!(pin(json!({ "account": "work", "sessionId": session_id, "pinned": true })), 200);
    assert_eq!(pin(json!({ "folder": "/work/app", "pinned": true })), 200);
    assert_eq!(pin(json!({ "folder": "/work/other", "pinned": true })), 200);
    assert_eq!(pin(json!({ "account": "work", "sessionId": "nope", "pinned": true })), 400, "no such session");
    assert_eq!(pin(json!({ "pinned": true })), 400, "nothing named");

    let state = read("/api/state");
    assert_eq!(state["pinnedFolders"], json!(["/work/app", "/work/other"]));
    assert_eq!(state["sessions"][0]["pinned"], true);
    let item = &read("/api/history")["items"][0];
    assert_eq!(item["pinned"], true);
    // The page searches what was typed in the conversation.
    assert_eq!(item["promptText"], "fix the login bug\nnow the token refresh");
    assert!(m.state.join("pins.json").exists());

    assert_eq!(pin(json!({ "account": "work", "sessionId": session_id, "pinned": false })), 200);
    assert_eq!(pin(json!({ "folder": "/work/app", "pinned": false })), 200);
    let state = read("/api/state");
    assert_eq!(state["pinnedFolders"], json!(["/work/other"]));
    assert_eq!(state["sessions"][0]["pinned"], false);
    assert_eq!(read("/api/history")["items"][0]["pinned"], false);

    // An account's colour lives in the registry, in the tool's own folder.
    let colour = |body: Value| m.post("/api/accounts/color", &token, "Content-Type: application/json\r\n", &body.to_string()).0;
    let colour_of = || read("/api/state")["accounts"].as_array().unwrap().iter().find(|a| a["name"] == "work").unwrap()["color"].clone();
    assert_eq!(colour(json!({ "name": "work", "color": "#AA3366" })), 200);
    assert_eq!(colour_of(), "#aa3366");
    assert_eq!(colour(json!({ "name": "work", "color": "red" })), 400, "not a colour");
    assert_eq!(colour(json!({ "name": "nobody", "color": "#aa3366" })), 400, "no such account");
    assert_eq!(colour_of(), "#aa3366", "a refused colour changes nothing");
    assert_eq!(colour(json!({ "name": "work", "color": "" })), 200);
    assert_eq!(colour_of(), Value::Null);
}

#[test]
fn usage_by_session_for_a_day() {
    let mut m = Machine::new("usage", 47813);
    let project = m.account("work").join("projects").join("-work-app");
    fs::create_dir_all(&project).unwrap();
    let session_id = "aaaa0004-3333-4444-5555-666677778888";
    let reply = |id: &str, at: &str, out: u64| {
        format!(r#"{{"type":"assistant","timestamp":"{at}","message":{{"model":"claude-opus-5-5","id":"{id}","usage":{{"input_tokens":1,"output_tokens":{out},"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}}}}"#)
    };
    let transcript = [
        r#"{"type":"user","cwd":"/work/app","timestamp":"2026-11-10T06:20:00.000Z","message":{"role":"user","content":"fix the login bug"}}"#.to_string(),
        reply("msg_1", "2026-11-10T06:30:00.000Z", 100),
        reply("msg_2", "2026-11-11T06:30:00.000Z", 900),
    ];
    fs::write(project.join(format!("{session_id}.jsonl")), transcript.join("\n")).unwrap();
    // Its sub-agents, one of them a workflow's, each with a reply written over two lines.
    let agents = project.join(session_id).join("subagents");
    fs::create_dir_all(agents.join("workflows").join("wf_1")).unwrap();
    let twice = |id: &str, at: &str, out: u64| [reply(id, at, out), reply(id, at, out)].join("\n");
    fs::write(agents.join("agent-a1.jsonl"), twice("msg_3", "2026-11-10T07:00:00.000Z", 40)).unwrap();
    fs::write(agents.join("workflows").join("wf_1").join("agent-a2.jsonl"), twice("msg_4", "2026-11-11T07:00:00.000Z", 5)).unwrap();
    m.seal();

    m.start();
    let token = m.token();
    let (_, body) = m.get("/api/history", Some(&token), None);
    let history: Value = serde_json::from_str(&body).unwrap();
    let items = history["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "sub-agents are not sessions of their own: {body}");
    assert_eq!(items[0]["tokens"]["output"], 1045, "the session's tokens include its sub-agents', each reply once");
    // 2026-11-10 00:00 UTC is hour 498408.
    let (status, body) = m.get("/api/usage/sessions?from=498408&to=498432", Some(&token), None);
    assert_eq!(status, 200, "{body}");
    let day: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(day["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(day["sessions"][0]["sessionId"], session_id);
    assert_eq!(day["sessions"][0]["tokens"]["output"], 140, "only that day's replies: {body}");
    let (_, body) = m.get("/api/usage/sessions?from=400000&to=400024", Some(&token), None);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["sessions"], json!([]));
    assert_eq!(m.get("/api/usage/sessions", Some(&token), None).0, 400, "hours are required");
}

#[test]
fn wrapped_keeps_the_year_after_transcripts_are_gone() {
    let mut m = Machine::new("wrapped", 47826);
    let project = m.account("work").join("projects").join("-work-app");
    fs::create_dir_all(&project).unwrap();
    let session_id = "aaaa0005-3333-4444-5555-666677778888";
    let prompt = |at: &str, text: &str| {
        format!(r#"{{"type":"user","cwd":"/work/app","timestamp":"{at}","message":{{"role":"user","content":"{text}"}}}}"#)
    };
    let reply = |id: &str, at: &str, out: u64| {
        format!(r#"{{"type":"assistant","timestamp":"{at}","message":{{"model":"claude-opus-5-5","id":"{id}","usage":{{"input_tokens":1,"output_tokens":{out},"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}}}}"#)
    };
    let transcript = [
        prompt("2026-11-10T06:20:00.000Z", "commit the login fix and push"),
        reply("msg_1", "2026-11-10T06:30:00.000Z", 100),
        prompt("2026-11-11T06:20:00.000Z", "commit again [Image #1]"),
        reply("msg_2", "2026-11-11T06:30:00.000Z", 900),
    ];
    let file = project.join(format!("{session_id}.jsonl"));
    fs::write(&file, transcript.join("\n")).unwrap();
    m.seal();

    m.start();
    let token = m.token();
    // 2026-01-01 00:00 UTC is hour 490896, 2027-01-01 hour 499656.
    let year = |m: &Machine, from: u32, to: u32| {
        let (status, body) = m.get(&format!("/api/wrapped?from={from}&to={to}"), Some(&token), None);
        assert_eq!(status, 200, "{body}");
        serde_json::from_str::<Value>(&body).unwrap()
    };
    let first = year(&m, 490896, 499656);
    assert_eq!(first["conversations"], 1, "{first}");
    assert_eq!(first["prompts"], 2);
    assert_eq!(first["images"], 1, "a pasted picture");
    assert_eq!(first["words"][0], json!({ "word": "commit", "count": 2 }));
    assert_eq!(first["projects"][0]["name"], "app");
    assert_eq!(first["models"][0]["id"], "claude-opus-5-5");
    assert_eq!(first["hours"].as_array().unwrap().len(), 2, "two hours with tokens");
    assert_eq!(first["git"], Value::Null, "the folder is not in a git repository");
    assert_eq!(first["github"], Value::Null, "GitHub is not connected");
    assert!(m.state.join("wrapped.json").is_file());

    // Claude Code deletes a transcript a month after it was last used; Wrapped still has it.
    fs::remove_file(&file).unwrap();
    m.seal();
    let (_, body) = m.get("/api/history", Some(&token), None);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["items"], json!([]));
    let after = year(&m, 490896, 499656);
    assert_eq!(after["conversations"], 1, "{after}");
    assert_eq!(after["hours"], first["hours"]);
    assert_eq!(after["words"], first["words"]);

    assert_eq!(year(&m, 482136, 490896)["conversations"], 0, "none of it was in 2025");
    assert_eq!(m.get("/api/wrapped", Some(&token), None).0, 400, "the year is required");
    assert_eq!(m.get("/api/wrapped?from=490896&to=499656", None, None).0, 401, "and the key");
}

#[test]
fn open_in_editor() {
    let mut m = Machine::new("editor", 47814);
    // A stand-in editor on PATH: the fake claude, which writes down every call.
    fs::copy(FAKE_CLAUDE, m.root.join("bin").join(if cfg!(windows) { "zed.exe" } else { "zed" })).unwrap();
    let folder = m.root.join("code").join("app");
    fs::create_dir_all(&folder).unwrap();
    let project = m.account("work").join("projects").join("-code-app");
    fs::create_dir_all(&project).unwrap();
    let session_id = "aaaa0005-3333-4444-5555-666677778888";
    let line = json!({ "type": "user", "cwd": folder, "timestamp": "2026-11-10T06:20:00.000Z", "message": { "role": "user", "content": "tidy up" } });
    fs::write(project.join(format!("{session_id}.jsonl")), line.to_string()).unwrap();
    let under_home = m.home.join("work").join("site");
    fs::create_dir_all(&under_home).unwrap();
    let project = m.account("work").join("projects").join("-home-work-site");
    fs::create_dir_all(&project).unwrap();
    let line = json!({ "type": "user", "cwd": under_home, "timestamp": "2026-11-10T07:00:00.000Z", "message": { "role": "user", "content": "hello" } });
    fs::write(project.join("aaaa0006-3333-4444-5555-666677778888.jsonl"), line.to_string()).unwrap();
    m.seal();

    m.start();
    let token = m.token();
    let (status, body) = m.get("/api/editors", Some(&token), None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains(r#""id":"zed""#), "the editor on PATH is found: {body}");

    let open = |body: Value| m.post("/api/editor/open", &token, "Content-Type: application/json\r\n", &body.to_string());
    let (status, body) = open(json!({ "editor": "zed", "account": "work", "sessionId": session_id }));
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("Zed"), "{body}");
    let opened = |path: &Path| {
        let deadline = Instant::now() + Duration::from_secs(10);
        while Instant::now() < deadline {
            if m.log().lines().any(|l| l.split('\t').next() == Some(&*path.to_string_lossy())) {
                return true;
            }
            thread::sleep(Duration::from_millis(100));
        }
        false
    };
    assert!(opened(&folder), "the session's folder was opened: {}", m.log());

    // A folder above a session's is fine; one no session ran in is not, nor is a relative one.
    assert_eq!(open(json!({ "editor": "zed", "folder": folder.parent().unwrap() })).0, 200);
    assert!(opened(folder.parent().unwrap()));
    assert_eq!(open(json!({ "editor": "zed", "folder": m.root.join("elsewhere") })).0, 400);
    // The page writes folders under the home folder with a ~.
    assert_eq!(open(json!({ "editor": "zed", "folder": "~/work" })).0, 200);
    assert!(opened(&m.home.join("work")));
    assert_eq!(open(json!({ "editor": "zed", "folder": "code" })).0, 400);
    assert_eq!(open(json!({ "editor": "zed", "account": "work", "sessionId": "nope" })).0, 400);
    assert_eq!(open(json!({ "editor": "notepad-9000", "account": "work", "sessionId": session_id })).0, 400);
    assert_eq!(open(json!({ "account": "work", "sessionId": session_id })).0, 400, "the editor is required");
}

#[test]
fn page_folder_relative_to_where_it_started() {
    let m = Machine::new("ui-dir", 47822);
    // Started from a checkout with PADDOCK_UI_DIR=ui, as CONTRIBUTING says: the server, which
    // runs from the home folder, still serves the page from the checkout's ui folder.
    let checkout = m.root.join("checkout");
    fs::create_dir_all(checkout.join("ui")).unwrap();
    fs::write(checkout.join("ui").join("player.html"), "<!doctype html><title>from the checkout</title>").unwrap();
    // Its state folder is named the same way (PADDOCK_HOME=state, inside the checkout).
    let state = checkout.join("state");
    let started = m.command(&["--no-open"]).current_dir(&checkout).env("PADDOCK_UI_DIR", "ui").env("PADDOCK_HOME", "state").stdin(Stdio::null()).output().unwrap();
    assert!(started.status.success(), "{}", text(&started));
    let (status, body) = m.get("/player", None, None);
    assert_eq!(status, 200);
    assert!(body.contains("from the checkout"), "the page came from the folder named: {body}");
    // The server keeps its token where the command looks for it, not under the home folder.
    let token = fs::read_to_string(state.join("ui-token")).unwrap();
    let (status, _) = m.get("/api/state", Some(token.trim()), None);
    assert_eq!(status, 200, "the token the server checks is the one in the state folder");
    assert!(!m.home.join("state").exists(), "nothing was made under the home folder");
    let stopped = m.command(&["stop"]).current_dir(&checkout).env("PADDOCK_HOME", "state").output().unwrap();
    assert!(stopped.status.success(), "{}", text(&stopped));
}

#[test]
fn project_logo() {
    let mut m = Machine::new("logo", 47821);
    // A project under the home folder with a logo, one whose "logo" is not an image, and a
    // folder no session ran in.
    let site = m.home.join("work").join("my site");
    fs::create_dir_all(site.join("public")).unwrap();
    fs::write(site.join("public").join("favicon.svg"), r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>"#).unwrap();
    let plain = m.root.join("code").join("plain");
    fs::create_dir_all(&plain).unwrap();
    fs::write(plain.join("logo.png"), "not an image").unwrap();
    let elsewhere = m.root.join("elsewhere");
    fs::create_dir_all(&elsewhere).unwrap();
    fs::write(elsewhere.join("logo.svg"), "<svg/>").unwrap();
    for (dir, folder, id) in [("-home-work-my-site", &site, "aaaa0009-3333-4444-5555-666677778888"), ("-code-plain", &plain, "aaaa0010-3333-4444-5555-666677778888")] {
        let project = m.account("work").join("projects").join(dir);
        fs::create_dir_all(&project).unwrap();
        let line = json!({ "type": "user", "cwd": folder, "timestamp": "2026-11-10T06:20:00.000Z", "message": { "role": "user", "content": "hello" } });
        fs::write(project.join(format!("{id}.jsonl")), line.to_string()).unwrap();
    }
    m.seal();

    m.start();
    let token = m.token();
    let icon = |folder: &str| m.get(&format!("/api/project/icon?folder={folder}"), Some(&token), None);
    // The page names the folder with a ~ and encodes it as a URL does.
    let (status, body) = icon("~%2Fwork%2Fmy%20site");
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("<svg"), "the logo itself: {body}");
    let plain_folder: String = plain.to_string_lossy().bytes().map(|b| format!("%{b:02X}")).collect();
    assert_eq!(icon(&plain_folder).0, 404, "a file named like a logo that is not an image");
    let elsewhere_folder: String = elsewhere.to_string_lossy().bytes().map(|b| format!("%{b:02X}")).collect();
    assert_eq!(icon(&elsewhere_folder).0, 400, "a folder no session ran in");
    assert_eq!(icon("work").0, 400, "a relative folder");
    assert_eq!(m.get("/api/project/icon", Some(&token), None).0, 400, "no folder");
    assert_eq!(m.get("/api/project/icon?folder=~%2Fwork%2Fmy%20site", None, None).0, 401, "the key is needed");
}

/// A transcript of `replies` replies in /code/app, with Claude's tool calls and their results.
/// `round(n)` gives each reply's tool call, as (tool, input, result text, is it an error).
fn work_transcript(project: &Path, session_id: &str, first: &str, prompts: &[(usize, &str)], replies: usize, round: impl Fn(usize) -> (&'static str, Value, String, bool)) {
    let mut lines = vec![json!({ "type": "user", "cwd": "/code/app", "timestamp": "2026-11-10T06:00:00.000Z", "message": { "role": "user", "content": first } }).to_string()];
    for n in 0..replies {
        let at = format!("2026-11-10T07:{:02}:00.000Z", n % 60);
        for (after, text) in prompts.iter().filter(|(after, _)| *after == n) {
            let _ = after;
            lines.push(json!({ "type": "user", "timestamp": at, "message": { "role": "user", "content": text } }).to_string());
        }
        let (tool, input, result, is_error) = round(n);
        let id = format!("toolu_{n}");
        lines.push(json!({ "type": "assistant", "timestamp": at, "message": { "id": format!("msg_{n}"), "model": "claude-opus-5-5", "role": "assistant",
            "content": [{ "type": "tool_use", "id": id, "name": tool, "input": input }],
            "usage": { "input_tokens": 20000, "output_tokens": 500, "cache_creation_input_tokens": 0, "cache_read_input_tokens": 100000 } } }).to_string());
        lines.push(json!({ "type": "user", "timestamp": at, "message": { "role": "user",
            "content": [{ "type": "tool_result", "tool_use_id": id, "is_error": is_error, "content": result }] } }).to_string());
    }
    fs::write(project.join(format!("{session_id}.jsonl")), lines.join("\n")).unwrap();
}

#[test]
fn spots_a_session_going_round_in_circles() {
    let mut m = Machine::new("loops", 47819);
    let project = m.account("work").join("projects").join("-code-app");
    fs::create_dir_all(&project).unwrap();
    // Stuck: flips one line back and forth, and the same test keeps failing.
    let stuck = "aaaa0007-3333-4444-5555-666677778888";
    work_transcript(&project, stuck, "make the login work", &[(17, "still not working, same error")], 24, |n| {
        if n % 2 == 0 {
            let (old, new) = if n % 4 == 0 { ("let ok = false;", "let ok = true;") } else { ("let ok = true;", "let ok = false;") };
            ("Edit", json!({ "file_path": "/code/app/src/login.ts", "old_string": old, "new_string": new }), "The file has been updated.".into(), false)
        } else {
            ("Bash", json!({ "command": "npm test" }), format!("Exit code 1\nFAIL src/login.test.ts ({n} ms)\nError: expected 200, got 401"), true)
        }
    });
    // Calm, and as big: every edit adds something new, and the tests pass.
    let calm = "aaaa0008-3333-4444-5555-666677778888";
    work_transcript(&project, calm, "build the settings page", &[], 24, |n| {
        if n % 2 == 0 {
            ("Edit", json!({ "file_path": format!("/code/app/src/part{n}.ts"), "old_string": "", "new_string": format!("export const part{n} = {n};\nexport const more{n} = true;") }), "The file has been updated.".into(), false)
        } else {
            ("Bash", json!({ "command": "npm test" }), "Tests: 12 passed".into(), false)
        }
    });
    m.seal();

    m.start();
    let token = m.token();
    let verdict = |session: &str| {
        let (_, body) = m.get("/api/history", Some(&token), None);
        let history: Value = serde_json::from_str(&body).unwrap();
        history["items"].as_array().unwrap().iter().find(|i| i["sessionId"] == session).unwrap()["loop"].clone()
    };
    let flagged = verdict(stuck);
    assert_eq!(flagged["measured"], true, "{flagged}");
    assert_eq!(flagged["look"], true, "{flagged}");
    let reasons = flagged["reasons"].to_string();
    assert!(reasons.contains("came back") && reasons.contains("Error: expected 200, got 401"), "{reasons}");
    assert!(reasons.contains("still not working"), "{reasons}");
    let fine = verdict(calm);
    assert_eq!(fine["measured"], true, "{fine}");
    assert_eq!(fine["look"], false, "a big job is not a loop: {fine}");

    // "Not a loop" hides it; taking that back brings it back.
    let dismiss = |on: bool| m.post("/api/loops/dismiss", &token, "Content-Type: application/json\r\n", &json!({ "account": "work", "sessionId": stuck, "dismissed": on }).to_string()).0;
    assert_eq!(dismiss(true), 200);
    let hidden = verdict(stuck);
    assert_eq!((hidden["look"].clone(), hidden["dismissed"].clone()), (json!(false), json!(true)), "{hidden}");
    assert_eq!(dismiss(false), 200);
    assert_eq!(verdict(stuck)["look"], true);
    assert_eq!(m.post("/api/loops/dismiss", &token, "Content-Type: application/json\r\n", r#"{"account":"work","sessionId":"nope"}"#).0, 400);
}

// ------------------------------------------------------------------- updates

type Files = Arc<Mutex<HashMap<String, Vec<u8>>>>;

/// A stand-in for GitHub's releases on 127.0.0.1: answers each GET from `files`.
fn release_server(port: u16, files: Files) -> String {
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = Vec::new();
            let mut buf = [0u8; 1024];
            while !request.windows(4).any(|w| w == b"\r\n\r\n") {
                match stream.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => request.extend_from_slice(&buf[..n]),
                }
            }
            let head = String::from_utf8_lossy(&request).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            let found = files.lock().unwrap().get(&path).cloned();
            let (status, body) = match found {
                Some(body) => ("200 OK", body),
                None => ("404 Not Found", b"not found".to_vec()),
            };
            let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", body.len()).as_bytes());
            let _ = stream.write_all(&body);
        }
    });
    format!("http://127.0.0.1:{port}")
}

/// The release file for this system, as release.yml names it.
fn asset_name() -> String {
    let os = if cfg!(target_os = "macos") { "macos" } else if cfg!(windows) { "windows" } else { "linux" };
    let arch = if std::env::consts::ARCH == "aarch64" { "arm64" } else { std::env::consts::ARCH };
    format!("paddock-{os}-{arch}{}", if cfg!(windows) { ".exe" } else { "" })
}

/// SHA-256 with the system's own tool, to write the checksum list the way a release does.
fn sha256_of(path: &Path) -> String {
    let out = if cfg!(windows) {
        Command::new("certutil").args(["-hashfile"]).arg(path).arg("SHA256").output().unwrap()
    } else if cfg!(target_os = "macos") {
        Command::new("shasum").args(["-a", "256"]).arg(path).output().unwrap()
    } else {
        Command::new("sha256sum").arg(path).output().unwrap()
    };
    let text = String::from_utf8_lossy(&out.stdout).to_string();
    let hash = if cfg!(windows) { text.lines().nth(1).unwrap_or("").replace(' ', "") } else { text.split_whitespace().next().unwrap_or("").to_string() };
    hash.to_lowercase()
}

/// Publish `program` as release `tag` for this system, with a correct checksum list.
fn publish(files: &Files, tag: &str, program: &Path) {
    let asset = asset_name();
    let mut files = files.lock().unwrap();
    files.insert("/latest.json".into(), json!({ "tag_name": tag, "html_url": format!("https://example.invalid/{tag}"), "body": "Better things." }).to_string().into_bytes());
    files.insert(format!("/download/{tag}/{asset}"), fs::read(program).unwrap());
    files.insert(format!("/download/{tag}/checksums.txt"), format!("{}  {asset}\n", sha256_of(program)).into_bytes());
}

#[test]
fn update_installs_a_checked_release() {
    let mut m = Machine::new("update", 47815);
    let installed = m.installed();
    fs::create_dir_all(installed.parent().unwrap()).unwrap();
    fs::copy(EXE, &installed).unwrap();
    m.seal();
    // The "new version" is the fake claude, told to say it is paddock 99.0.0.
    let files: Files = Arc::default();
    let base = release_server(47816, files.clone());
    publish(&files, "v99.0.0", Path::new(FAKE_CLAUDE));
    let update = |exe: &Path, args: &[&str]| {
        output_copied(m.command_at(exe, args).env("PADDOCK_UPDATE_BASE", &base).env("FAKE_VERSION_LINE", "paddock 99.0.0").stdin(Stdio::null()))
    };
    let original = fs::read(EXE).unwrap();

    let out = update(&installed, &["update", "--check"]);
    assert!(out.status.success() && text(&out).contains("99.0.0 is out"), "{}", text(&out));
    assert_eq!(fs::read(&installed).unwrap(), original, "--check changes nothing");

    // A download that does not match the checksum list is refused.
    let sums = "/download/v99.0.0/checksums.txt".to_string();
    let good = files.lock().unwrap().insert(sums.clone(), format!("{}  {}\n", "0".repeat(64), asset_name()).into_bytes()).unwrap();
    let out = update(&installed, &["update"]);
    assert!(!out.status.success() && text(&out).contains("does not match"), "{}", text(&out));
    assert_eq!(fs::read(&installed).unwrap(), original, "nothing was replaced");

    // With the right checksum it is put in place, and remembered for the page's "what's new".
    files.lock().unwrap().insert(sums, good);
    let out = update(&installed, &["update"]);
    assert!(out.status.success() && text(&out).contains("Installed v99.0.0"), "{}", text(&out));
    assert_eq!(fs::read(&installed).unwrap(), fs::read(FAKE_CLAUDE).unwrap(), "the new program is in place");
    let state: Value = serde_json::from_str(&fs::read_to_string(m.state.join("update.json")).unwrap()).unwrap();
    assert_eq!(state["justUpdated"]["to"], "v99.0.0", "{state}");
    assert_eq!(state["latest"], "v99.0.0");

    // A copy the installer did not put in place never replaces itself.
    let out = update(Path::new(EXE), &["update"]);
    assert!(!out.status.success() && text(&out).contains("not put in place by its installer"), "{}", text(&out));
}

/// The server's pid, or None while nothing answers.
fn server_pid(port: u16, token: &str) -> Option<u64> {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).ok()?;
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let request = format!("GET /api/ping HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nX-CC-Token: {token}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()?;
    let mut raw = String::new();
    let _ = stream.read_to_string(&mut raw);
    let body: Value = serde_json::from_str(raw.split_once("\r\n\r\n")?.1).ok()?;
    body["pid"].as_u64()
}

#[test]
fn server_restarts_on_an_update() {
    let mut m = Machine::new("restart", 47817);
    let installed = m.installed();
    fs::create_dir_all(installed.parent().unwrap()).unwrap();
    fs::copy(EXE, &installed).unwrap();
    m.seal();
    let files: Files = Arc::default();
    let base = release_server(47818, files.clone());
    publish(&files, "v99.0.0", Path::new(EXE));

    let started = output_copied(m.command_at(&installed, &["--no-open"]).env("PADDOCK_UPDATE_BASE", &base).stdin(Stdio::null()));
    assert!(started.status.success(), "{}", text(&started));
    let token = m.token();
    let before = server_pid(m.port, &token).expect("the server answers");

    // The page's report preview: version and system, nothing about the home folder.
    let (status, body) = m.get("/api/diagnostics", Some(&token), None);
    assert_eq!(status, 200, "{body}");
    assert!(body.contains(env!("CARGO_PKG_VERSION")), "{body}");
    assert!(!body.contains(&*m.home.to_string_lossy()), "no paths: {body}");

    let json = "Content-Type: application/json\r\n";
    let (status, body) = m.post("/api/settings/auto-update", &token, json, r#"{"on":false}"#);
    assert_eq!(status, 200, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["auto"], false);
    let (status, body) = m.post("/api/update/check", &token, json, "{}");
    assert_eq!(status, 200, "{body}");
    let checked: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(checked["latest"], "v99.0.0", "{checked}");
    assert_eq!(checked["available"], true);
    assert_eq!(checked["managed"], true, "it runs from where the installer puts it");

    // Update now: installed, and the server comes back as a new process.
    let (status, body) = m.post("/api/update/install", &token, json, "{}");
    assert_eq!(status, 200, "{body}");
    assert!(body.contains("v99.0.0"), "{body}");
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut after = None;
    while Instant::now() < deadline {
        if let Some(pid) = server_pid(m.port, &token).filter(|pid| *pid != before) {
            after = Some(pid);
            break;
        }
        thread::sleep(Duration::from_millis(200));
    }
    assert!(after.is_some(), "the server restarted on the new program: {}", fs::read_to_string(m.state.join("ui.log")).unwrap_or_default());
    let (_, body) = m.get("/api/state", Some(&token), None);
    let state: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(state["update"]["justUpdated"]["to"], "v99.0.0", "{}", state["update"]);
}

#[test]
fn server_guards_and_disconnect() {
    let mut m = Machine::new("server", 47808);
    m.agents("work", json!([background("aaaa0001", "blocked", None)]));
    m.seal();

    let started = m.start();
    assert!(text(&started).contains("started"), "{}", text(&started));
    let token = m.token();

    assert_eq!(m.get("/api/state", None, None).0, 401, "no token");
    assert_eq!(m.get("/api/state", Some("wrong"), None).0, 401, "wrong token");
    assert_eq!(m.get("/api/state", Some(&token), Some("evil.example")).0, 403, "wrong host");
    assert_eq!(m.get("/", None, Some("evil.example")).0, 403, "wrong host for the page");
    assert_eq!(m.get("/", None, None).0, 200, "the page itself needs no token");
    // The Simple layout is served like the others, and refused like them.
    for page in ["/simple", "/simple.js", "/simple.css"] {
        assert_eq!(m.get(page, None, None).0, 200, "{page}");
    }
    assert!(m.get("/simple", None, None).1.contains("/simple.js"), "the Simple page loads its script");
    assert_eq!(m.get("/simple", None, Some("evil.example")).0, 403, "wrong host for the Simple page");
    // So is the Player layout.
    for page in ["/player", "/player.js", "/player.css"] {
        assert_eq!(m.get(page, None, None).0, 200, "{page}");
    }
    let player = m.get("/player", None, None).1;
    assert!(player.contains("/player.js") && player.contains("/settings.js"), "the Player page loads its script and Settings");
    assert_eq!(m.get("/player", None, Some("evil.example")).0, 403, "wrong host for the Player page");
    assert_eq!(m.post("/api/refresh", &token, "Content-Type: application/json\r\nOrigin: http://evil.example\r\n", "{}").0, 403);
    assert_eq!(m.post("/api/refresh", &token, "Content-Type: text/plain\r\n", "{}").0, 415);
    assert_eq!(m.post("/api/refresh", &token, "Content-Type: application/json\r\n", "{}").0, 200);
    assert_eq!(m.post("/api/nothing", &token, "Content-Type: application/json\r\n", "{}").0, 404);

    let (status, body) = m.get("/api/state", Some(&token), None);
    assert_eq!(status, 200);
    let state: Value = serde_json::from_str(&body[body.find('{').unwrap()..=body.rfind('}').unwrap()]).unwrap();
    assert_eq!(state["sessions"][0]["key"], "work:aaaa0001");
    assert!(state["accounts"].as_array().unwrap().iter().any(|a| a["name"] == "work"));
    assert!(state["sessions"][0].get("accountDir").is_none(), "the page is not told account folders' full paths");

    assert!(text(&m.run(&["--no-open"])).contains("already running"), "a second start must not start a second server");

    let (status, _) = m.post("/api/shutdown", &token, "Content-Type: application/json\r\n", "{}");
    assert_eq!(status, 200);
    let deadline = Instant::now() + Duration::from_secs(10);
    while m.state.join("ui.pid").exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(100));
    }
    assert!(!m.state.join("ui.pid").exists(), "Disconnect must stop the server and remove its marker");
    assert!(text(&m.run(&["stop"])).contains("not running"));
}

#[test]
fn server_stops_itself_when_no_page_is_open() {
    let mut m = Machine::new("idle", 47809);
    m.seal();
    let started = m.command(&["--no-open"]).env("PADDOCK_IDLE_SECONDS", "2").stdin(Stdio::null()).output().unwrap();
    assert!(started.status.success(), "{}", text(&started));
    assert!(m.state.join("ui.pid").exists());
    let deadline = Instant::now() + Duration::from_secs(15);
    while m.state.join("ui.pid").exists() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(200));
    }
    assert!(!m.state.join("ui.pid").exists(), "the server should stop after the idle limit");
    assert!(fs::read_to_string(m.state.join("ui.log")).unwrap().contains("no page open"));
}

#[test]
fn setup_can_be_repeated() {
    let mut m = Machine::new("setup", 47810);
    fs::write(m.home.join(".zshrc"), "export KEEP=1\nalias kt=\"CLAUDE_CONFIG_DIR=~/.claude-work claude\"\n").unwrap();
    m.seal();

    let first = m.run(&["setup", "--yes", "--command", "cs-test", "--port", "4999", "--shortcut"]);
    assert!(first.status.success(), "{}", text(&first));
    let config: Value = serde_json::from_str(&fs::read_to_string(m.state.join("config.json")).unwrap()).unwrap();
    assert_eq!(config["command"], "cs-test");
    assert_eq!(config["port"], 4999);
    assert_eq!(config["shortcut"], true);

    let registry: Value = serde_json::from_str(&fs::read_to_string(m.state.join("accounts.json")).unwrap()).unwrap();
    let names: Vec<&str> = registry["accounts"].as_array().unwrap().iter().map(|a| a["name"].as_str().unwrap()).collect();
    assert_eq!(names, ["default", "work"]);

    if cfg!(windows) {
        assert!(m.root.join("localappdata").join("paddock").join("bin").join("cs-test.cmd").exists());
    } else {
        // An alias the person already had for the folder keeps its name.
        assert_eq!(registry["accounts"][1]["alias"], "kt");
        assert!(m.home.join(".local").join("bin").join("cs-test").exists());
        let rc = fs::read_to_string(m.home.join(".zshrc")).unwrap();
        assert!(rc.starts_with("export KEEP=1\n"), "{rc}");
        assert_eq!(rc.matches("aliases.sh").count(), 2, "one line, naming the file twice: {rc}");
        assert!(m.home.join(".zshrc.paddock-backup").exists());

        // A second run changes nothing and renames the command cleanly.
        let second = m.run(&["setup", "--yes", "--command", "cs-two"]);
        assert!(second.status.success(), "{}", text(&second));
        assert_eq!(fs::read_to_string(m.home.join(".zshrc")).unwrap(), rc);
        assert!(m.home.join(".local").join("bin").join("cs-two").exists());
        assert!(!m.home.join(".local").join("bin").join("cs-test").exists(), "the old command link is its own launcher");
        let config: Value = serde_json::from_str(&fs::read_to_string(m.state.join("config.json")).unwrap()).unwrap();
        assert_eq!(config["port"], 4999, "answers that were not given again are kept");
    }
}

#[test]
fn first_setup_starts_paddock() {
    let mut m = Machine::new("first-run", 47835);
    m.seal();
    let config = m.state.join("config.json");

    // No terminal and nothing asked for (an unattended install, CI): it ends as it always has.
    let quiet = m.run(&["setup", "--yes"]);
    assert!(quiet.status.success(), "{}", text(&quiet));
    assert!(text(&quiet).contains("Start it with:") && !text(&quiet).contains("Starting Paddock"), "{}", text(&quiet));
    assert!(!m.server_running());

    // The first setup with --start (as with a person at the terminal) starts Paddock.
    fs::remove_file(&config).unwrap();
    let first = m.run(&["setup", "--yes", "--start", "--no-open"]);
    assert!(first.status.success(), "{}", text(&first));
    assert!(text(&first).contains("Paddock started.") && text(&first).contains("Paddock is running. Next time"), "{}", text(&first));
    assert!(m.server_running());

    // Setup again (changing an answer, or after an update) leaves the running one alone.
    let pid = fs::read_to_string(m.state.join("ui.pid")).unwrap();
    let again = m.run(&["setup", "--yes", "--start", "--no-open"]);
    assert!(again.status.success() && !text(&again).contains("Starting Paddock"), "{}", text(&again));
    assert_eq!(fs::read_to_string(m.state.join("ui.pid")).unwrap(), pid);

    // --no-start keeps even a first setup from starting it.
    assert!(m.run(&["stop"]).status.success());
    fs::remove_file(&config).unwrap();
    let held = m.run(&["setup", "--yes", "--start", "--no-start"]);
    assert!(held.status.success() && !text(&held).contains("Starting Paddock"), "{}", text(&held));
    assert!(!m.server_running());
}

#[test]
fn an_install_from_before_the_rename_moves_over() {
    let m = Machine::new("old-name", 47830);
    // As cc-sessions 2.7 left it: the program and its command, its settings, the
    // app shortcut and fish's shortcut file.
    let (old_exe, old_state) = if cfg!(windows) {
        (m.root.join("localappdata").join("cc-sessions").join("cc-sessions.exe"), m.root.join("appdata").join("cc-sessions"))
    } else {
        (m.home.join(".local").join("share").join("cc-sessions").join("cc-sessions"), m.home.join(".config").join("cc-sessions"))
    };
    fs::create_dir_all(old_exe.parent().unwrap()).unwrap();
    fs::copy(EXE, &old_exe).unwrap();
    let bin = m.home.join(".local").join("bin");
    if cfg!(windows) {
        let bin = old_exe.parent().unwrap().join("bin");
        fs::create_dir_all(&bin).unwrap();
        fs::write(bin.join("cc-sessions.cmd"), format!("@echo off\r\nrem cc-sessions command. Do not edit.\r\n\"{}\" %*\r\n", old_exe.display())).unwrap();
    } else {
        fs::create_dir_all(&bin).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&old_exe, bin.join("cc-sessions")).unwrap();
    }
    fs::create_dir_all(&old_state).unwrap();
    let registry = json!({ "version": 1, "accounts": [{ "name": "default", "dir": m.home.join(".claude").to_string_lossy() }] });
    fs::write(old_state.join("accounts.json"), registry.to_string()).unwrap();
    fs::write(old_state.join("config.json"), json!({ "command": "cc-sessions", "port": 47830, "shortcut": true, "manageAliases": true }).to_string()).unwrap();
    let app = m.home.join("Applications").join("Claude Sessions.app");
    let desktop = m.home.join(".local").join("share").join("applications").join("cc-sessions.desktop");
    if cfg!(target_os = "macos") {
        fs::create_dir_all(app.join("Contents")).unwrap();
        fs::write(app.join("Contents").join("Info.plist"), "<string>dev.cc-sessions.launcher</string>").unwrap();
    } else if cfg!(unix) {
        fs::create_dir_all(desktop.parent().unwrap()).unwrap();
        fs::write(&desktop, "[Desktop Entry]\nName=Claude Sessions\n").unwrap();
    }
    let fish = m.home.join(".config").join("fish").join("conf.d");
    if cfg!(unix) {
        fs::create_dir_all(&fish).unwrap();
        fs::write(fish.join("cc-sessions.fish"), "# Generated by cc-sessions from its account registry.\n").unwrap();
    }

    // The first run of the new program, auto-updated in the old place, with no PADDOCK_HOME.
    let run = |args: &[&str]| output_copied(m.command_at(&old_exe, args).env_remove("PADDOCK_HOME").stdin(Stdio::null()));
    let listed = run(&["account", "list"]);
    assert!(listed.status.success() && text(&listed).contains("default"), "{}", text(&listed));

    let new_state = old_state.with_file_name("paddock");
    assert!(new_state.join("accounts.json").exists(), "the settings moved");
    let config: Value = serde_json::from_str(&fs::read_to_string(new_state.join("config.json")).unwrap()).unwrap();
    assert_eq!(config["command"], "paddock");
    assert_eq!(config["port"], 47830, "the rest of the settings are kept");
    if cfg!(windows) {
        let bin = old_exe.parent().unwrap().join("bin");
        assert!(bin.join("paddock.cmd").exists() && bin.join("cc-sessions.cmd").exists(), "both commands, in the folder already on PATH");
    } else {
        assert!(fs::symlink_metadata(&old_state).unwrap().file_type().is_symlink(), "the old path still leads to the settings");
        assert_eq!(fs::read_link(bin.join("paddock")).unwrap(), old_exe, "paddock starts the same program");
        assert_eq!(fs::read_link(bin.join("cc-sessions")).unwrap(), old_exe, "and cc-sessions still does");
        assert!(!fish.join("cc-sessions.fish").exists() && fish.join("paddock.fish").exists());
    }
    if cfg!(target_os = "macos") {
        assert!(!app.exists() && m.home.join("Applications").join("Paddock.app").exists());
    } else if cfg!(unix) {
        assert!(!desktop.exists() && desktop.with_file_name("paddock.desktop").exists());
    }

    // A 2.7 updater checks the download it saved as cc-sessions-<system> by its version line.
    let saved = old_exe.with_file_name(if cfg!(windows) { "cc-sessions-windows-x86_64.exe" } else { "cc-sessions-macos-arm64" });
    fs::copy(EXE, &saved).unwrap();
    let version = output_copied(Command::new(&saved).arg("--version"));
    assert!(String::from_utf8_lossy(&version.stdout).starts_with("cc-sessions 2."), "{}", text(&version));
    let version = m.run(&["--version"]);
    assert!(String::from_utf8_lossy(&version.stdout).starts_with("paddock 2."), "{}", text(&version));

    // Once moved, nothing is moved again.
    let again = run(&["account", "list"]);
    assert!(again.status.success() && text(&again).contains("default"), "{}", text(&again));
    assert!(new_state.join("accounts.json").exists());
}

/// What the stand-in GitHub was asked: the path, the Authorization header and the body.
type Calls = Arc<Mutex<Vec<(String, String, String)>>>;

/// A stand-in for github.com and its API: the device flow (the code, one "pending", then a
/// key that is about to run out), renewing the key once, and GraphQL for the key it knows.
fn github_server(port: u16, calls: Calls) -> String {
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    thread::spawn(move || {
        let mut polls = 0;
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = Vec::new();
            let mut buf = [0u8; 4096];
            let mut head_end = None;
            loop {
                if head_end.is_none() {
                    head_end = request.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4);
                }
                if let Some(end) = head_end {
                    let head = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
                    let length = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
                    if request.len() >= end + length {
                        break;
                    }
                }
                match stream.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => request.extend_from_slice(&buf[..n]),
                }
            }
            let end = head_end.unwrap_or(request.len());
            let head = String::from_utf8_lossy(&request[..end]).to_string();
            let body = String::from_utf8_lossy(&request[end..]).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            let auth = head.lines().find_map(|l| l.strip_prefix("Authorization: ")).unwrap_or("").to_string();
            calls.lock().unwrap().push((path.clone(), auth.clone(), body.clone()));
            let key = |token: &str, refresh: &str, seconds: i64| json!({ "access_token": token, "expires_in": seconds, "refresh_token": refresh, "refresh_token_expires_in": 15897600, "token_type": "bearer", "scope": "" });
            let day = |date: &str, count: i64| json!({ "date": date, "contributionCount": count });
            let (status, answer) = match path.as_str() {
                "/login/device/code" if body.contains("client_id=Iv23") => ("200 OK", json!({ "device_code": "dev-1", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 1 })),
                "/login/oauth/access_token" if body.contains("grant_type=refresh_token") => match body.contains("refresh_token=ghr_one") {
                    true => ("200 OK", key("ghu_two", "ghr_two", 28800)),
                    false => ("200 OK", json!({ "error": "bad_refresh_token" })),
                },
                "/login/oauth/access_token" if body.contains("device_code=dev-1") => {
                    polls += 1;
                    match polls {
                        1 => ("200 OK", json!({ "error": "authorization_pending" })),
                        // Sixty seconds left: the next use renews it.
                        _ => ("200 OK", key("ghu_one", "ghr_one", 60)),
                    }
                }
                "/graphql" if auth == "Bearer ghu_one" || auth == "Bearer ghu_two" => match body.contains("contributionsCollection") {
                    false => ("200 OK", json!({ "data": { "viewer": { "login": "octo-dev", "avatarUrl": "https://avatars.example/u/1" } } })),
                    true => ("200 OK", json!({ "data": { "viewer": {
                        "login": "octo-dev", "createdAt": "2021-03-04T10:00:00Z", "followers": { "totalCount": 25 },
                        "thisYear": { "restrictedContributionsCount": 2143, "contributionCalendar": { "totalContributions": 2365, "weeks": [
                            { "contributionDays": [day("2026-09-12", 4), day("2026-09-13", 86), day("2026-09-14", 0)] } ] } },
                        "lastYear": { "contributionCalendar": { "totalContributions": 416 } },
                        "repositories": { "nodes": [
                            { "createdAt": "2026-02-01T00:00:00Z", "pushedAt": "2026-11-01T00:00:00Z", "stargazerCount": 12, "primaryLanguage": { "name": "TypeScript" } },
                            { "createdAt": "2024-02-01T00:00:00Z", "pushedAt": "2026-10-01T00:00:00Z", "stargazerCount": 3, "primaryLanguage": { "name": "Rust" } } ] },
                    } } })),
                },
                "/graphql" => ("401 Unauthorized", json!({ "message": "Bad credentials" })),
                _ => ("404 Not Found", json!({ "message": "Not Found" })),
            };
            let answer = answer.to_string();
            let _ = stream.write_all(format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len()).as_bytes());
        }
    });
    format!("http://127.0.0.1:{port}")
}

#[test]
fn github_sign_in() {
    let mut m = Machine::new("github", 47823);
    m.seal();
    let calls: Calls = Arc::default();
    let base = github_server(47824, calls.clone());
    let started = m.command(&["--no-open"]).env("PADDOCK_GITHUB_BASE", &base).stdin(Stdio::null()).output().unwrap();
    assert!(started.status.success(), "{}", text(&started));
    let token = m.token();
    let json_body = "Content-Type: application/json\r\n";
    let status = || {
        let (code, body) = m.get("/api/github", Some(&token), None);
        assert_eq!(code, 200, "{body}");
        (serde_json::from_str::<Value>(&body).unwrap(), body)
    };
    assert_eq!(status().0["connected"], false);

    // Connecting shows a code to enter on github.com.
    let (code, body) = m.post("/api/github/connect", &token, json_body, "{}");
    assert_eq!(code, 200, "{body}");
    let shown: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(shown["signIn"]["userCode"], "WDJB-MJHT");
    assert_eq!(shown["signIn"]["verificationUri"], "https://github.com/login/device");

    // The page asks while the person enters it; GitHub says "pending" once, then sends the key.
    let deadline = Instant::now() + Duration::from_secs(20);
    let mut now = status().0;
    while (now["connected"] != true || !now["signIn"].is_null()) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(200));
        now = status().0;
    }
    assert_eq!(now["connected"], true, "{now}");
    assert_eq!(now["login"], "octo-dev");

    // The year's public figures: numbers and languages only.
    let (code, body) = m.post("/api/github/refresh", &token, json_body, "{}");
    assert_eq!(code, 200, "{body}");
    let now: Value = serde_json::from_str(&body).unwrap();
    let figures = &now["figures"];
    assert_eq!(figures["contributions"], 2365, "{now}");
    assert_eq!(figures["lastYear"], 416);
    assert_eq!(figures["privateCounted"], 2143);
    assert_eq!(figures["busiestDay"], json!({ "date": "2026-09-13", "count": 86 }));
    assert_eq!(figures["bestStreak"], 2);
    assert_eq!(figures["languages"], json!([["Rust", 1], ["TypeScript", 1]]));
    assert_eq!(figures["reposMade"], 1);
    assert_eq!(figures["starsOnThem"], 12);

    // The key never reaches the page.
    for shown in [body, status().1] {
        assert!(!shown.contains("ghu_") && !shown.contains("ghr_"), "the page saw a key: {shown}");
    }
    // It is kept where only its owner can read it, and was renewed once, with no secret.
    let file = m.state.join("github.json");
    let saved: Value = serde_json::from_str(&fs::read_to_string(&file).unwrap()).unwrap();
    assert_eq!(saved["refreshToken"], "ghr_two", "renewed with the refresh token");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&file).unwrap().permissions().mode() & 0o777, 0o600);
    }
    let calls = calls.lock().unwrap().clone();
    assert_eq!(calls.iter().filter(|c| c.2.contains("grant_type=refresh_token")).count(), 1, "{calls:?}");
    assert!(calls.iter().all(|c| !c.2.contains("client_secret")), "{calls:?}");
    assert!(calls.iter().filter(|c| c.0.starts_with("/login/")).all(|c| c.1.is_empty()), "the key goes only to the API: {calls:?}");
    assert!(calls.iter().any(|c| c.0 == "/graphql" && c.1 == "Bearer ghu_two"), "{calls:?}");

    // Disconnecting forgets the key and the figures.
    let (code, body) = m.post("/api/github/disconnect", &token, json_body, "{}");
    assert_eq!(code, 200, "{body}");
    let now: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(now["connected"], false);
    assert!(now["figures"].is_null());
    assert!(!file.exists() && !m.state.join("github-stats.json").exists());
}

/// A stand-in for the global AI index (index/): takes a year and answers a place; deletes.
fn index_server(port: u16, calls: Calls) -> String {
    json_server(port, calls, |path, _| {
        let place = |n: i64| json!({ "place": n, "top": n as f64 * 10.0 });
        match path {
            "/v1/me" => json!({ "year": 2026, "people": 10, "tokens": place(2), "days": place(3), "streak": place(4), "claudeCommits": place(5), "shown": false, "login": null }),
            "/v1/me/delete" => json!({ "deleted": 1 }),
            _ => json!({ "error": "Not found." }),
        }
    })
}

/// A small JSON server for the tests: every request is noted in `calls`, and `answer` says what
/// to send back for its path and body.
fn json_server(port: u16, calls: Calls, answer: impl Fn(&str, &str) -> Value + Send + 'static) -> String {
    let listener = std::net::TcpListener::bind(("127.0.0.1", port)).unwrap();
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = Vec::new();
            let mut buf = [0u8; 4096];
            let mut head_end = None;
            loop {
                if head_end.is_none() {
                    head_end = request.windows(4).position(|w| w == b"\r\n\r\n").map(|i| i + 4);
                }
                if let Some(end) = head_end {
                    let head = String::from_utf8_lossy(&request[..end]).to_ascii_lowercase();
                    let length = head.lines().find_map(|l| l.strip_prefix("content-length:")).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
                    if request.len() >= end + length {
                        break;
                    }
                }
                match stream.read(&mut buf) {
                    Ok(0) | Err(_) => break,
                    Ok(n) => request.extend_from_slice(&buf[..n]),
                }
            }
            let end = head_end.unwrap_or(request.len());
            let head = String::from_utf8_lossy(&request[..end]).to_string();
            let body = String::from_utf8_lossy(&request[end..]).to_string();
            let path = head.split_whitespace().nth(1).unwrap_or("/").to_string();
            let reply = answer(&path, &body);
            calls.lock().unwrap().push((path.clone(), String::new(), body));
            let (status, answer) = match reply.get("status").and_then(Value::as_u64) {
                Some(code) => (code, reply["body"].to_string()),
                None => (200, reply.to_string()),
            };
            let _ = stream.write_all(format!("HTTP/1.1 {status} X\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{answer}", answer.len()).as_bytes());
        }
    });
    format!("http://127.0.0.1:{port}")
}

#[test]
fn joins_the_global_index_with_totals_only() {
    let mut m = Machine::new("index", 47827);
    let project = m.account("work").join("projects").join("-work-app");
    fs::create_dir_all(&project).unwrap();
    let transcript = [
        r#"{"type":"user","cwd":"/work/app","timestamp":"2026-11-10T06:20:00.000Z","message":{"role":"user","content":"commit the login fix and push"}}"#,
        r#"{"type":"assistant","timestamp":"2026-11-10T06:30:00.000Z","message":{"model":"claude-opus-5-5","id":"msg_1","usage":{"input_tokens":1,"output_tokens":100,"cache_creation_input_tokens":0,"cache_read_input_tokens":0}}}"#,
    ];
    fs::write(project.join("aaaa0006-3333-4444-5555-666677778888.jsonl"), transcript.join("\n")).unwrap();
    m.seal();
    let calls: Calls = Arc::default();
    let base = index_server(47828, calls.clone());
    let started = m.command(&["--no-open"]).env("PADDOCK_INDEX_BASE", &base).stdin(Stdio::null()).output().unwrap();
    assert!(started.status.success(), "{}", text(&started));
    let token = m.token();
    let json_body = "Content-Type: application/json\r\n";
    let (_, body) = m.get("/api/index", Some(&token), None);
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["joined"], false, "off until joined");
    assert!(calls.lock().unwrap().is_empty(), "nothing is sent before joining");

    // Joining answers at once and sends this year's totals in the background, in India's time;
    // the place comes back.
    let (code, body) = m.post("/api/index/join", &token, json_body, r#"{"show":false,"offset":330}"#);
    assert_eq!(code, 200, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["joined"], true);
    let settled = || {
        let deadline = Instant::now() + Duration::from_secs(20);
        loop {
            let (_, body) = m.get("/api/index", Some(&token), None);
            let status: Value = serde_json::from_str(&body).unwrap();
            if status["sending"] == false || Instant::now() > deadline {
                return (status, body);
            }
            thread::sleep(Duration::from_millis(100));
        }
    };
    let (status, body) = settled();
    assert_eq!(status["place"]["tokens"]["top"], 20.0, "{body}");
    assert!(status.get("id").is_none() && status.get("secret").is_none() && !body.contains("secret"), "the page never sees them: {body}");

    let sent = calls.lock().unwrap().clone();
    assert_eq!(sent.len(), 1);
    assert_eq!(sent[0].0, "/v1/me");
    let year: Value = serde_json::from_str(&sent[0].2).unwrap();
    let keys = |v: &Value| v.as_object().unwrap().keys().cloned().collect::<Vec<_>>().join(" ");
    assert_eq!(keys(&year), "figures github id secret show version year");
    assert_eq!(
        keys(&year["figures"]),
        "claudeCommits commits conversations days fresh output peakHour projects prompts streak tokens topModel"
    );
    assert_eq!(year["figures"]["tokens"], 101);
    assert_eq!(year["figures"]["days"], 1);
    assert_eq!(year["figures"]["peakHour"], 11, "the 06:00 UTC hour starts at 11:30 in India, as Wrapped counts it");
    assert_eq!(year["figures"]["topModel"], "claude-opus-5-5");
    assert_eq!(year["github"], Value::Null);
    assert!(!sent[0].2.contains("work/app") && !sent[0].2.contains("login fix"), "no folder, no prompt: {}", sent[0].2);
    let saved = m.state.join("index.json");
    assert!(saved.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(&saved).unwrap().permissions().mode() & 0o777, 0o600, "only its owner can read the secret");
    }

    // Shown needs GitHub to confirm the name. Without it the year still goes, unnamed, and the
    // page says why.
    let (code, body) = m.post("/api/index/join", &token, json_body, r#"{"show":true,"offset":330}"#);
    assert_eq!(code, 200, "{body}");
    let (status, body) = settled();
    assert!(status["note"].as_str().unwrap_or("").contains("Connect GitHub"), "{body}");
    let last: Value = serde_json::from_str(&calls.lock().unwrap().last().unwrap().2).unwrap();
    assert_eq!((last["show"].clone(), last["github"].clone()), (json!(false), Value::Null));

    // Leaving deletes what this computer sent, with its own id and secret, and forgets them.
    let (code, body) = m.post("/api/index/leave", &token, json_body, "{}");
    assert_eq!(code, 200, "{body}");
    assert_eq!(serde_json::from_str::<Value>(&body).unwrap()["joined"], false);
    let sent = calls.lock().unwrap().clone();
    let delete = sent.iter().find(|c| c.0 == "/v1/me/delete").expect("a delete");
    let delete: Value = serde_json::from_str(&delete.2).unwrap();
    assert_eq!((delete["id"].clone(), delete["secret"].clone()), (year["id"].clone(), year["secret"].clone()));
    assert!(!saved.exists());
}

#[test]
fn github_web_sign_in() {
    let mut m = Machine::new("github-web", 47829);
    m.seal();
    let calls: Calls = Arc::default();
    // Ports of their own: 47830 is the old-name test's, which can run at the same time.
    let github = github_server(47836, calls.clone());
    // Paddock's sign-in server (index/src/auth.rs): a ticket for a key that is about to run out,
    // once; and renewing it.
    let auth = json_server(47837, calls.clone(), |path, body| match path {
        "/auth/redeem" if body.contains("\"ticket\":\"t-1\"") => json!({ "access_token": "ghu_one", "expires_in": 60, "refresh_token": "ghr_one", "refresh_token_expires_in": 15897600, "token_type": "bearer" }),
        "/auth/refresh" if body.contains("ghr_one") => json!({ "access_token": "ghu_two", "expires_in": 28800, "refresh_token": "ghr_two", "refresh_token_expires_in": 15897600, "token_type": "bearer" }),
        _ => json!({ "status": 400, "body": { "error": "This sign-in has expired or was already used." } }),
    });
    let started = m.command(&["--no-open"]).env("PADDOCK_GITHUB_BASE", &github).env("PADDOCK_INDEX_BASE", &auth).stdin(Stdio::null()).output().unwrap();
    assert!(started.status.success(), "{}\n--- ui.log ---\n{}", text(&started), m.server_log());
    let token = m.token();
    let json_body = "Content-Type: application/json\r\n";
    let status = || serde_json::from_str::<Value>(&m.get("/api/github", Some(&token), None).1).unwrap();

    // Where to send the browser: Paddock's sign-in server, with a state of this Paddock's own;
    // it comes back to the page it left.
    let (code, body) = m.post("/api/github/connect-web", &token, json_body, r##"{"back":"/player#/usage"}"##);
    assert_eq!(code, 200, "{body}");
    let url = serde_json::from_str::<Value>(&body).unwrap()["url"].as_str().unwrap().to_string();
    assert!(url.starts_with(&format!("{auth}/auth/github?state=")) && url.ends_with("&port=47829"), "{url}");
    let state = url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    assert_eq!(status()["webWaiting"], true);

    // The way back needs no key, so it lets in only this Paddock's own state.
    let (code, body) = m.get("/github/signed-in?state=forged&ticket=t-1", None, None);
    assert_eq!(code, 400, "{body}");
    assert!(body.contains("not from a sign-in this Paddock started"), "{body}");
    assert_eq!(status()["webWaiting"], true, "someone else's link leaves the real sign-in waiting");

    // GitHub's way back, through Paddock's server: the ticket for the key, then the page it left.
    let (code, location) = location_of(&m, &format!("/github/signed-in?state={state}&ticket=t-1"));
    assert_eq!((code, location.as_str()), (303, "/player#/usage"));
    let now = status();
    assert_eq!((now["connected"].clone(), now["login"].clone(), now["via"].clone()), (json!(true), json!("octo-dev"), json!("web")), "{now}");
    assert_eq!(now["webWaiting"], false);
    assert!(!now.to_string().contains("ghu_"), "the key never comes to the page");
    let redeemed = calls.lock().unwrap().iter().find(|c| c.0 == "/auth/redeem").cloned().expect("redeemed");
    assert!(redeemed.2.contains(&format!("\"state\":\"{state}\"")), "{}", redeemed.2);
    assert_eq!(m.get(&format!("/github/signed-in?state={state}&ticket=t-1"), None, None).0, 400, "once");
    // Never back to another site.
    let (_, body) = m.post("/api/github/connect-web", &token, json_body, r#"{"back":"//evil.example/"}"#);
    let url = serde_json::from_str::<Value>(&body).unwrap()["url"].as_str().unwrap().to_string();
    let state = url.split("state=").nth(1).unwrap().split('&').next().unwrap().to_string();
    let (code, location) = location_of(&m, &format!("/github/signed-in?state={state}&ticket=t-1"));
    assert_eq!((code, location.as_str()), (303, "/"), "a path of this server only");

    // A key made this way is renewed through Paddock's server, not GitHub.
    let (code, body) = m.post("/api/github/refresh", &token, json_body, "{}");
    assert_eq!(code, 200, "{body}");
    let calls = calls.lock().unwrap().clone();
    assert!(calls.iter().any(|c| c.0 == "/auth/refresh" && c.2.contains("ghr_one")), "{calls:?}");
    assert!(!calls.iter().any(|c| c.0 == "/login/oauth/access_token" && c.2.contains("grant_type=refresh_token")), "not renewed at GitHub: {calls:?}");
    assert!(calls.iter().any(|c| c.0 == "/graphql" && c.1 == "Bearer ghu_two"), "the renewed key is used: {calls:?}");
}

/// A GET's status and Location header.
fn location_of(m: &Machine, path: &str) -> (u16, String) {
    let mut stream = TcpStream::connect(("127.0.0.1", m.port)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    stream.write_all(format!("GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n", m.port).as_bytes()).unwrap();
    let mut raw = String::new();
    let _ = stream.read_to_string(&mut raw);
    let status = raw.split_whitespace().nth(1).and_then(|s| s.parse().ok()).unwrap_or(0);
    let location = raw.lines().find_map(|l| l.strip_prefix("Location: ").or_else(|| l.strip_prefix("location: "))).unwrap_or("").trim().to_string();
    (status, location)
}
