//! The index's one table, in PostgreSQL. On the server it lives in its own schema of the
//! existing database, reached through a login that can use only that schema (its search
//! path points there), so the names here are unqualified.

use std::time::Duration;

use postgres::{Client, NoTls};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::check::{Owner, Submission};

/// Entries not sent again for this long are removed.
const KEEP: &str = "2 years";
/// The most the leaderboard shows at once.
pub const LEADERBOARD_MAX: i64 = 100;

/// What the leaderboard can be ranked by: the name the page uses, and its column.
pub const MEASURES: [(&str, &str); 4] = [("tokens", "tokens"), ("days", "days"), ("streak", "streak"), ("claudeCommits", "claude_commits")];

const SCHEMA: &str = "
create table if not exists people (
    id text not null,
    year int not null,
    secret_hash text not null,
    tokens bigint not null,
    fresh bigint not null,
    output bigint not null,
    days int not null,
    streak int not null,
    peak_hour int not null,
    conversations int not null,
    prompts int not null,
    projects int not null,
    commits int not null,
    claude_commits int not null,
    top_model text not null default '',
    shown boolean not null default false,
    github_id bigint,
    github_login text,
    version text not null default '',
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (id, year)
);
create index if not exists people_year_tokens on people (year, tokens desc);
create unique index if not exists people_one_shown_per_github on people (year, github_id) where shown;
";

#[derive(Debug)]
pub enum Refused {
    /// Someone else's entry: the secret does not match.
    NotYours,
    Failed(String),
}

impl From<postgres::Error> for Refused {
    fn from(e: postgres::Error) -> Self {
        Refused::Failed(e.to_string())
    }
}

pub fn hash(secret: &str) -> String {
    Sha256::digest(secret.as_bytes()).iter().map(|b| format!("{b:02x}")).collect()
}

pub struct Store {
    client: Client,
}

impl Store {
    /// The one connection the server shares. One that dies quietly (Postgres restarted, the
    /// network between went away) is noticed in seconds rather than when the system gives up on
    /// it many minutes later, while every request waits behind it; the next request reconnects.
    pub fn connect(url: &str) -> Result<Store, postgres::Error> {
        let mut config: postgres::Config = url.parse()?;
        config
            .connect_timeout(Duration::from_secs(5))
            .tcp_user_timeout(Duration::from_secs(10))
            .keepalives(true)
            .keepalives_idle(Duration::from_secs(30))
            .keepalives_interval(Duration::from_secs(10))
            .keepalives_retries(3);
        let mut client = config.connect(NoTls)?;
        client.batch_execute(SCHEMA)?;
        Ok(Store { client })
    }

    pub fn is_closed(&self) -> bool {
        self.client.is_closed()
    }

    /// Put in a computer's year, or replace it. `github` is the confirmed (id, login) when it
    /// asked to be shown; the same GitHub account shown from another computer stops being shown.
    pub fn submit(&mut self, s: &Submission, github: Option<(i64, String)>) -> Result<Value, Refused> {
        let mut tx = self.client.transaction()?;
        let theirs = hash(&s.secret);
        if let Some(row) = tx.query_opt("select secret_hash from people where id = $1 limit 1", &[&s.id])? {
            if row.get::<_, String>(0) != theirs {
                return Err(Refused::NotYours);
            }
        }
        let f = &s.figures;
        let (github_id, login) = match &github {
            Some((id, login)) => (Some(*id), Some(login.clone())),
            None => (None, None),
        };
        if let Some(gid) = github_id {
            tx.execute("update people set shown = false where year = $1 and github_id = $2 and id <> $3", &[&s.year, &gid, &s.id])?;
        }
        tx.execute(
            "insert into people (id, year, secret_hash, tokens, fresh, output, days, streak, peak_hour, conversations, prompts,
                 projects, commits, claude_commits, top_model, shown, github_id, github_login, version)
             values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
             on conflict (id, year) do update set
                 tokens = excluded.tokens, fresh = excluded.fresh, output = excluded.output, days = excluded.days,
                 streak = excluded.streak, peak_hour = excluded.peak_hour, conversations = excluded.conversations,
                 prompts = excluded.prompts, projects = excluded.projects, commits = excluded.commits,
                 claude_commits = excluded.claude_commits, top_model = excluded.top_model, shown = excluded.shown,
                 github_id = excluded.github_id, github_login = excluded.github_login, version = excluded.version,
                 updated_at = now()",
            &[
                &s.id, &s.year, &theirs, &f.tokens, &f.fresh, &f.output, &f.days, &f.streak, &f.peak_hour, &f.conversations,
                &f.prompts, &f.projects, &f.commits, &f.claude_commits, &f.top_model, &github_id.is_some(), &github_id, &login,
                &s.version,
            ],
        )?;
        tx.commit()?;
        let mut place = self.place(s.year, s)?;
        place["shown"] = json!(github.is_some());
        place["login"] = json!(github.map(|(_, login)| login));
        Ok(place)
    }

    /// Where a year sits: for each measure, how many did more, as a place and a top share.
    fn place(&mut self, year: i32, s: &Submission) -> Result<Value, Refused> {
        let f = &s.figures;
        let row = self.client.query_one(
            "select count(*),
                    count(*) filter (where tokens > $2),
                    count(*) filter (where days > $3),
                    count(*) filter (where streak > $4),
                    count(*) filter (where claude_commits > $5)
             from people where year = $1",
            &[&year, &f.tokens, &f.days, &f.streak, &f.claude_commits],
        )?;
        let people: i64 = row.get(0);
        let at = |i: usize| {
            let ahead: i64 = row.get(i);
            let place = ahead + 1;
            json!({ "place": place, "top": (place as f64 / people.max(1) as f64 * 1000.0).ceil() / 10.0 })
        };
        Ok(json!({
            "year": year,
            "people": people,
            "tokens": at(1),
            "days": at(2),
            "streak": at(3),
            "claudeCommits": at(4),
        }))
    }

    /// The year for everyone: how many joined, the middle of each measure, and the leaderboard
    /// of those shown, ranked by `by` (one of MEASURES; anything else is tokens).
    pub fn index(&mut self, year: i32, by: &str, limit: i64) -> Result<Value, Refused> {
        let (by, column) = MEASURES.iter().copied().find(|(name, _)| *name == by).unwrap_or(MEASURES[0]);
        let row = self.client.query_one(
            "select count(*),
                    coalesce(percentile_cont(0.5) within group (order by tokens), 0)::bigint,
                    coalesce(percentile_cont(0.5) within group (order by days), 0)::bigint,
                    coalesce(percentile_cont(0.5) within group (order by streak), 0)::bigint,
                    coalesce(percentile_cont(0.5) within group (order by claude_commits), 0)::bigint
             from people where year = $1",
            &[&year],
        )?;
        let board: Vec<Value> = self
            .client
            .query(
                // The column comes from MEASURES, never from the request.
                &format!(
                    "select github_login, tokens, days, streak, claude_commits, top_model from people
                     where year = $1 and shown and github_login is not null
                     order by {column} desc, tokens desc, github_login limit $2"
                ),
                &[&year, &limit.clamp(1, LEADERBOARD_MAX)],
            )?
            .iter()
            .enumerate()
            .map(|(i, r)| {
                json!({
                    "place": i + 1,
                    "login": r.get::<_, String>(0),
                    "tokens": r.get::<_, i64>(1),
                    "days": r.get::<_, i32>(2),
                    "streak": r.get::<_, i32>(3),
                    "claudeCommits": r.get::<_, i32>(4),
                    "topModel": r.get::<_, String>(5),
                })
            })
            .collect();
        Ok(json!({
            "year": year,
            "by": by,
            "people": row.get::<_, i64>(0),
            "middle": {
                "tokens": row.get::<_, i64>(1),
                "days": row.get::<_, i64>(2),
                "streak": row.get::<_, i64>(3),
                "claudeCommits": row.get::<_, i64>(4),
            },
            "leaderboard": board,
        }))
    }

    /// Everything a computer sent, every year. Nothing is kept after this.
    pub fn delete(&mut self, owner: &Owner) -> Result<u64, Refused> {
        let theirs = hash(&owner.secret);
        if let Some(row) = self.client.query_opt("select secret_hash from people where id = $1 limit 1", &[&owner.id])? {
            if row.get::<_, String>(0) != theirs {
                return Err(Refused::NotYours);
            }
        }
        Ok(self.client.execute("delete from people where id = $1", &[&owner.id])?)
    }

    /// Entries not sent again in two years.
    pub fn sweep(&mut self) -> Result<u64, Refused> {
        Ok(self.client.execute(&format!("delete from people where updated_at < now() - interval '{KEEP}'"), &[])?)
    }
}
