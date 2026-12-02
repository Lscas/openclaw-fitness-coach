# Fitness Coach for OpenClaw

[简体中文](README.zh-CN.md)

Log a workout in one message, correct a set afterward, and review your training alongside Garmin data. Fitness Coach is an OpenClaw plugin for a single user. It stores workout and health data in SQLite on the Gateway host and works with the chat channels you already use.

## Install

Run these commands on the machine hosting the OpenClaw Gateway. Fitness Coach requires Node.js 22.13 or later and an existing OpenClaw installation.

```sh
git clone https://github.com/Lscas/openclaw-fitness-coach.git
cd openclaw-fitness-coach
npm ci
openclaw plugins install --link .
openclaw plugins enable fitness-coach
```

Reload the Gateway using your normal service manager, then run `openclaw plugins info fitness-coach`. If your OpenClaw tool policy uses an allowlist, allow the plugin or its tools in the agent that will log training. See [OpenClaw's local plugin installation guide](https://docs.openclaw.ai/cli/plugins/install).

## Use it in chat

- “Log two sets of 12 push-ups. Start a new session.”
- “Same session, add one set of 10.” or “Change set 2 to 10 reps.”
- “Undo that last workout message.” Undo uses the receipt from that message. If the session has since changed, edit the affected set directly.
- “How did I train bodyweight squats last time?” or “Set my weekly goal to four working sets of bodyweight squats.”
- “My left knee felt uncomfortable during squats, 2 out of 10. I reduced the depth.” A next-morning observation can be linked to the same episode. A missing response stays pending.

The review separates recorded working sets, sets that meet the configured effort rule, and sets with unknown effort. Running comparisons group treadmill, outdoor, trail, and explicitly named routes. The weekly summary reports sample coverage and proposes one follow-up action tied to the recorded evidence.

## Connect Garmin

Garmin is optional. To authorize it, run the login script as the Gateway user on the deployment machine. It prompts locally for credentials and MFA. Use `--cn` for a Garmin Connect China account and set `GARMIN_REGION=cn` for subsequent syncs.

```sh
node scripts/garmin_login.mjs
node scripts/garmin_daily_sync.mjs
# Optional historical activity and wellness import.
node scripts/garmin_backfill.mjs --days=90
```

The default database is `data/fitness/fitness.db` inside the OpenClaw state directory. Garmin authorization files default to the adjacent `garmin_tokens` directory. The sync stores Garmin's available activity heart-rate curves, all-day heart-rate samples, overnight HRV, Pulse Ox and daily summaries. Coverage varies by device and by what Garmin Connect returns. The plugin uses the unofficial [garminconnect-js](https://github.com/DynamicsNinja/garminconnect-js) client.

| Environment variable | Purpose |
| --- | --- |
| `OPENCLAW_STATE_DIR` | State directory, defaulting to `~/.openclaw` |
| `FITNESS_DB_PATH` | Override the SQLite file path |
| `GARMIN_TOKEN_DIR` | Override the Garmin token directory |
| `GARMIN_REGION` | `global` or `cn` |
| `GARMIN_SYNC_DAYS` | Days included in the scheduled daily sync, default 2 |

Per-plugin configuration can supply `dbPath`, `garminTokenDir` and `garminRegion`. When using per-plugin overrides, set the matching environment variables for standalone scripts so they use the same database and tokens. Dates follow the host's local time.

## Weekly reports

`node scripts/fitness_weekly_report.mjs` prints a Chinese-language report from the existing database. Schedule this script and the daily sync with your host scheduler if desired. On POSIX, `--send` sends through an existing OpenClaw Telegram integration. It requires `FITNESS_TELEGRAM_TO` to match an allowlisted private chat ID. The script reads `OPENCLAW_CONFIG_PATH` if set, and uses `OPENCLAW_BIN` or the `openclaw` executable on PATH.

Raw samples and tokens stay on the deployment host. Requested summaries pass through your configured OpenClaw model and chat channel. Use a trusted agent and private channel for personal health or workout notes. Discomfort tracking is for recording observations and checking how they change over time.

## Test

```sh
npm ci
npm test
```

The tests use temporary databases and synthetic data with simulated Garmin responses. They require no account.

[MIT License](LICENSE)
