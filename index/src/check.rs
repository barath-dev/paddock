//! What a computer may send, and the checks it has to pass. Only totals: nothing that
//! names a project, a folder or a prompt can be expressed here.

use serde::Deserialize;

/// A computer's year, as Paddock sends it.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Submission {
    /// A random id made on the computer, the same every year.
    pub id: String,
    /// A random secret made with it: only the computer that made an entry can change or delete it.
    pub secret: String,
    pub year: i32,
    #[serde(default)]
    pub version: String,
    pub figures: Figures,
    /// On the public leaderboard, by GitHub name.
    #[serde(default)]
    pub show: bool,
    /// A GitHub sign-in, only to confirm the name when `show` is on. Never kept.
    #[serde(default)]
    pub github: Option<String>,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Figures {
    pub tokens: i64,
    /// Without cache reads.
    pub fresh: i64,
    pub output: i64,
    pub days: i32,
    pub streak: i32,
    pub peak_hour: i32,
    pub conversations: i32,
    pub prompts: i32,
    pub projects: i32,
    pub commits: i32,
    pub claude_commits: i32,
    /// A model's id, like claude-opus-5-5.
    pub top_model: String,
}

/// The identity a computer sends with every request.
#[derive(Debug, Clone, Deserialize)]
pub struct Owner {
    pub id: String,
    pub secret: String,
}

pub fn is_id(id: &str) -> bool {
    (32..=36).contains(&id.len()) && id.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase() || c == '-')
}

pub fn is_secret(secret: &str) -> bool {
    secret.len() == 64 && secret.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

/// Ranges no real year goes beyond: a year has 366 days, and no one reads ten trillion tokens.
pub fn validate(s: &Submission, this_year: i32) -> Result<(), String> {
    if !is_id(&s.id) || !is_secret(&s.secret) {
        return Err("The id or the secret is not in the expected form.".into());
    }
    if s.year < 2025 || s.year > this_year {
        return Err(format!("Only years from 2025 to {this_year} are taken."));
    }
    let f = &s.figures;
    let checks: [(&str, bool); 12] = [
        ("tokens", (0..=10_000_000_000_000).contains(&f.tokens)),
        ("fresh", (0..=f.tokens).contains(&f.fresh)),
        ("output", (0..=f.fresh).contains(&f.output)),
        ("days", (0..=366).contains(&f.days)),
        ("streak", (0..=f.days).contains(&f.streak)),
        ("peakHour", (0..=23).contains(&f.peak_hour)),
        ("conversations", (0..=1_000_000).contains(&f.conversations)),
        ("prompts", (0..=10_000_000).contains(&f.prompts)),
        ("projects", (0..=100_000).contains(&f.projects)),
        ("commits", (0..=1_000_000).contains(&f.commits)),
        ("claudeCommits", (0..=f.commits).contains(&f.claude_commits)),
        ("topModel", f.top_model.len() <= 64 && f.top_model.chars().all(|c| c.is_ascii_alphanumeric() || ".-_".contains(c))),
    ];
    if let Some((name, _)) = checks.iter().find(|(_, ok)| !ok) {
        return Err(format!("{name} is out of range."));
    }
    if s.version.len() > 32 {
        return Err("version is too long.".into());
    }
    if s.show && s.github.as_deref().is_none_or(str::is_empty) {
        return Err("Being shown on the leaderboard needs GitHub connected in Paddock, to confirm the name.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn sample() -> Submission {
        Submission {
            id: "0b5f6c1e-2d3a-4b5c-8d9e-0f1a2b3c4d5e".into(),
            secret: "a".repeat(64),
            year: 2026,
            version: "2.11.0".into(),
            figures: Figures {
                tokens: 4_000_000_000,
                fresh: 80_000_000,
                output: 14_000_000,
                days: 120,
                streak: 23,
                peak_hour: 17,
                conversations: 112,
                prompts: 1566,
                projects: 33,
                commits: 954,
                claude_commits: 765,
                top_model: "claude-opus-5-5".into(),
            },
            show: false,
            github: None,
        }
    }

    #[test]
    fn takes_a_real_year() {
        assert_eq!(validate(&sample(), 2026), Ok(()));
    }

    #[test]
    fn refuses_what_no_year_has() {
        let bad = |f: fn(&mut Submission)| {
            let mut s = sample();
            f(&mut s);
            validate(&s, 2026)
        };
        assert!(bad(|s| s.figures.days = 400).is_err());
        assert!(bad(|s| s.figures.streak = 121).is_err(), "a streak longer than the days used");
        assert!(bad(|s| s.figures.fresh = s.figures.tokens + 1).is_err());
        assert!(bad(|s| s.figures.tokens = -1).is_err());
        assert!(bad(|s| s.figures.claude_commits = 955).is_err());
        assert!(bad(|s| s.figures.top_model = "<script>".into()).is_err());
        assert!(bad(|s| s.year = 2027).is_err(), "not a year that has started");
        assert!(bad(|s| s.id = "../../etc".into()).is_err());
        assert!(bad(|s| s.secret = "short".into()).is_err());
        assert!(bad(|s| s.show = true).is_err(), "shown needs a GitHub sign-in to confirm the name");
    }
}
