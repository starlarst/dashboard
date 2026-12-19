# Realm of Valor dashboard

A FastAPI web game dashboard: hunting grounds, the Tower, an Adventurer Guild, a shop, an auction house, a
leaderboard and a community chat. Data lives in PostgreSQL.

## Run it

```bash
pip install -r requirements.txt
export DATABASE_URL="postgresql://user:password@host/dbname"
export SESSION_SECRET="$(python -c 'import secrets; print(secrets.token_urlsafe(48))')"
export ADMIN_USERNAME="Adventurer-XXXXXX"     # set after you create your admin account (see below)
python dashboard_app.py                        # listens on $PORT, default 25507
```

Tables are created automatically on first start.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection string (`NEON_DATABASE_URL` also works). |
| `SESSION_SECRET` | yes in production | Signs login cookies. If it is missing, a key is generated and stored, but on hosts with temporary disks **everyone is logged out on every deploy**. `FLASK_SECRET` is still accepted as the old name. |
| `ADMIN_USERNAME` | for admin access | The exact (case-sensitive) adventurer name of the admin account. Nobody is admin until this is set. |
| `DB_SSLMODE` | no | Defaults to `require`. Use `disable` for a local database. |
| `DB_POOL_MAX` | no | Connection pool size, default 8. |
| `PORT` | no | Default 25507. |
| `SESSION_HTTPS_ONLY` | no | Default `true`: cookies are only sent over HTTPS. Set `false` only for local HTTP development. |
| `CSP_MODE` | no | `enforce` turns the Content-Security-Policy on. The default is report-only (see below). |
| `ALLOWED_ORIGINS` | no | Comma-separated extra origins allowed to make state-changing requests, e.g. `https://app.example.com`. |
| `DDOS_BURST_LIMIT` | no | Max in-flight requests per IP before extra ones get a 429. Default 60. |
| `DATA_DIR`, `COMMUNITY_UPLOAD_DIR`, `MAX_UPLOAD_MB`, `MIN_FREE_MB` | no | Where chat uploads are stored and their limits. |

## Accounts

There are no emails and no third-party logins. Pressing **Create adventurer** generates:

* a unique adventurer name (`Adventurer-K7M2QX`),
* a 16 character password,
* a reset code (`XXXX-XXXX-XXXX-XXXX`).

They are shown **once**. Only salted scrypt hashes are stored, so nobody, including you, can read them back.
Using the reset code ("Forgot your password?") issues a new password **and** a new reset code.

**Losing both the password and the reset code means losing the account.** If a player loses only the reset code
and is still signed in elsewhere, or if you decide to help someone, an admin can issue a new reset code from the
admin panel (key icon next to the player). It never reveals or changes a password, and every use is logged.

### Creating the admin account

1. Create an adventurer normally and save the credentials.
2. Set `ADMIN_USERNAME` to that adventurer name and restart.
3. Sign in. The admin panel appears on the dashboard.

## Security notes

* Cross-site state-changing requests (POST/PUT/DELETE from another website) are refused.
* Sign-in, reset and sign-up are rate limited per IP. Bursts of parallel requests are slowed down, not banned,
  so players on a shared network are not locked out.
* **Content-Security-Policy** starts in *report-only* mode, so nothing can break. Open the site with the browser
  console open, click through the pages, and look for `Content-Security-Policy-Report-Only` violations. When it
  is quiet, set `CSP_MODE=enforce`.
* Never commit `.env`, database files or backups. `.gitignore` already excludes them.

## Tests

The tests run against a real PostgreSQL database (the app uses Postgres-only SQL), so a fake would prove nothing.

```bash
createdb rpgtest
export TEST_DATABASE_URL="postgresql://localhost/rpgtest"
pip install pytest httpx
pytest
```

Use a throwaway database. The tests create accounts and auctions in it.

## Backups

Player data lives only in Postgres. Check that your database host takes automatic backups **and** that you have
tried a restore. As a second layer:

```bash
DATABASE_URL="postgresql://..." ./scripts/backup.sh ./backups 14     # keeps the newest 14
```

Schedule it daily and copy the files off the machine. To restore into an empty database:

```bash
gunzip -c backups/rpg-YYYYMMDDTHHMMSSZ.sql.gz | psql "$DATABASE_URL"
```

## Project layout

| Path | What it is |
|---|---|
| `dashboard_app.py` | App, sign-in, admin, auctions, security middleware. |
| `community.py` | Community chat API. |
| `game_engine.py`, `guild_routes.py`, `routes_profile.py` | Game rules, guild and profile routes. |
| `db_pg.py` | Postgres connection pool and SQL compatibility layer. |
| `templates/` | One HTML page per screen. |
| `static/` | `dashboard.css`/`game-ui.css` (base design), `polish.css` (visual refinements, safe to tweak or remove), `community.css`/`community.js`, `layout.js` (sidebar). |
| `tests/` | Integration tests. |
| `scripts/backup.sh` | Database backup with rotation. |
