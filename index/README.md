# Paddock's global AI index

The small server behind Paddock's **Join the global AI index** setting (off unless you turn it
on). It answers one question, where your year with Claude Code and Codex sits among everyone who
joined, and keeps a leaderboard of the people who chose to be shown by their GitHub name. It runs
at `https://api.paddockcli.com`.

## What it keeps

One row per computer per year, and only these:

| Kept | What it is |
|---|---|
| `id`, `secret_hash` | A random id your Paddock made, and a hash of a random secret only your Paddock knows. The secret is what lets that computer, and only it, change or delete its row. |
| `tokens`, `fresh`, `output` | The year's tokens: all of them, without cache reads, and output only |
| `days`, `streak`, `peak_hour` | Days used, the longest run of days, the busiest hour |
| `conversations`, `prompts`, `projects` | How many of each, as numbers |
| `commits`, `claude_commits` | Your commits in your project folders, and the ones Claude co-wrote |
| `top_model` | The model used most, like `claude-opus-5-5` |
| `shown`, `github_id`, `github_login` | Only if you chose to be on the leaderboard: your GitHub name, which GitHub confirmed |
| `version`, `created_at`, `updated_at` | Paddock's version and when the row was written |

**Never kept:** prompts, project or folder names, paths, transcripts, IP addresses, or your
GitHub sign-in. When you ask to be shown, Paddock sends its GitHub sign-in once. The server
asks GitHub whose it is, then drops it. The limit on requests is counted in memory, by
address, for one minute, and never written down.

**Delete:** **Leave the index** in Paddock deletes every row your computer sent, for every year.
Rows that haven't been sent again in two years are deleted automatically.

The numbers are what each Paddock reports. The server checks they are possible (no year has 367
days, and a streak can't be longer than the days used) but cannot prove them.

## Signing in with GitHub

GitHub's web sign-in needs the app's client secret to turn a code into a key. A secret can't
be kept inside a program everyone downloads, so this server keeps it (`GITHUB_CLIENT_SECRET`)
and does that one step for Paddock (`src/auth.rs`):

1. Paddock opens `/auth/github` with a random state of its own and its port.
2. The server sends the browser to GitHub, with PKCE.
3. GitHub sends it back to `/auth/callback`, and the server turns the code into a key.
4. The server sends the browser on to `http://127.0.0.1:<port>/github/signed-in` with a one-time
   ticket. The key itself is never in an address.
5. Paddock redeems the ticket at `/auth/redeem` over HTTPS and keeps the key on the person's
   computer.

Keys made this way are renewed through `/auth/refresh`. Nothing is written down: sign-ins in
progress and tickets live in memory for minutes, and keys pass through without being kept.
Paddock's code-based sign-in (GitHub's device flow) needs none of this, and stays as the
fallback.

## API

| | |
|---|---|
| `GET /health` | `{"ok":true}` |
| `GET /v1/index?year=2026` | How many joined, the middle of each measure, and the top 50 of those shown |
| `POST /v1/me` | A computer's year in (see `src/check.rs`); its place out: for tokens, days, streak and commits with Claude, `{ "place": 12, "top": 4.1 }` (top 4.1%) |
| `POST /v1/me/delete` | `{ "id", "secret" }`: everything that computer sent, gone |
| `GET /auth/github`, `GET /auth/callback` | Signing in with GitHub on the web (above) |
| `POST /auth/redeem` | `{ "ticket", "state" }`: the key, once |
| `POST /auth/refresh` | `{ "refreshToken" }`: a new key for one made by signing in on the web |

At most 6 writes and 60 reads a minute from one address.

## Running it

Settings come from the environment:
- `DATABASE_URL` (required)
- `PORT` (default `8080`)
- `ALLOW_ORIGIN` (default `https://paddockcli.com`)
- `GITHUB_API` (default `https://api.github.com`)
- for signing in: `GITHUB_CLIENT_SECRET` (without it, web sign-in is off), `GITHUB_CLIENT_ID`
  (Paddock's GitHub App), `PUBLIC_URL` (default `https://api.paddockcli.com`) and `GITHUB_WEB`
  (default `https://github.com`)

It makes its one table when it starts.

```sh
cd index
DATABASE_URL="host=127.0.0.1 user=postgres dbname=paddock" cargo run
# The tests, against an empty database they may drop the table in:
PADDOCK_INDEX_TEST_DB="host=127.0.0.1 user=postgres dbname=paddock_index_test" cargo test
```

## On the server

It runs beside TMS on the same VPS, in its own compose project (`/opt/paddock`, from
`deploy/`). It is capped at 64 MB of memory, 20% of one CPU and 64 processes, with a read-only
file system and no Linux capabilities. It joins TMS's Docker network, so TMS's Caddy can reach
it at `paddock-index:8080` (the `api.paddockcli.com` block in the TMS repo's `Caddyfile`), and it
reaches TMS's PostgreSQL as `db`.

Its table lives in its own `paddock` schema of `tms_db`, through a `paddock` login that can use
only that schema. It is still in TMS's database, so TMS's nightly backup covers it, but TMS's
Prisma migrations never see it. The login was made once, as the database's owner:

```sql
create role paddock login password '…' connection limit 3;
create schema paddock authorization paddock;
alter role paddock in database tms_db set search_path = paddock;
alter role paddock set statement_timeout = '5s';
```

`/opt/paddock/.env` holds `DATABASE_URL=host=db port=5432 user=paddock password=… dbname=tms_db`
(mode 600, never in the repository).

`.github/workflows/index.yml` tests every change. On `main`, it builds a static binary into a
`FROM scratch` image, pushes it to `ghcr.io/barath-dev/paddock-index`, and deploys it over SSH
with these repository secrets:
- `VPS_HOST`
- `VPS_KNOWN_HOSTS`: the server's host key
- `PADDOCK_DEPLOY_KEY`: a key used only for this
- `PADDOCK_GITHUB_CLIENT_SECRET`: the GitHub App's client secret. The deploy writes it over
  SSH's input into `/opt/paddock/github.env` (mode 600).
