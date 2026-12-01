# MyPi — Pi Durable Companion & Background Worker

Run [Pi](https://pi.dev) coding sessions on a development machine or an always-on Mac mini, control them from your phone over LAN or Tailscale, and receive finished work on your laptop as a GitHub draft PR. Built with React Native / Expo and `@earendil-works/pi-durable`.

> Personal, experimental software. Expect rough edges and no production guarantees.

## How It Works

```text
Phone (MyPi app)                        Host / Mac mini (always on, Tailscale)
┌───────────────────┐  HTTP + SSE    ┌──────────────────────────────────────────────────┐
│ Sessions & Chat   │◄──────────────►│ mypi daemon (durable SQLite harnesses, full env) │
│ ❓ / ✅ Notices    │  Android FGS   │  ├─ Agent tools: read/write/edit + ask_user     │
│ Diff & Ship       │                │  │    bash ──► shell with GitHub/git creds gone  │
└───────────────────┘                │  │    + pi-compat (AGENTS.md, skills, ponytail)  │
                                     │  ├─ Worktrees: ~/.mypi/worktrees/<repo>-<id>     │
                                     │  ├─ Ship: commit → push mypi/<id> → draft PR ────┼──► GitHub
                                     │  └─ PR watcher: merged/closed → cleanup & archive│
                                     └──────────────────────────────────────────────────┘
                                                                                               │
                                                                    Laptop: git fetch / merge ◄┘
```

The daemon runs **Ship** with your `gh` / git credentials, while the agent's shell runs with those credentials stripped. That boundary separates writing code from pushing it.

## Features

### Mobile Companion & Notifications
- **Durable streaming chat:** thinking blocks, tool output, Steer / Queue / Stop controls, and session resume across daemon restarts.
- **Mobile review:** file browser, model and thinking-level picker, per-session drafts and reading position, and full-screen single-column Git diffs (`merge-base(baseRef, HEAD)` + working tree).
- **Local Android notifications:** foreground monitoring service (`mypi-monitor`) with no third-party push account required:
  - **❓ Question** (`ask_user` tool) with choice chips so the agent pauses until you answer.
  - **✅ Done** with the summary's first line and `+N −M` file counts.
  - **⚠️ Error** when a run stops with a failure.

### Pi Parity & Worker Lifecycle
- **Pi CLI compatibility (`pi-compat`):** discovers `AGENTS.override.md` / `AGENTS.md` / `CLAUDE.md` (global `~/.pi/agent` plus repo root down to `cwd`), loads skills from `.pi/skills`, `.agents/skills`, and `~/.agents/skills`, and toggles ponytail per session (on by default).
- **Isolated Git worktrees:** every session opened on a Git repository gets its own branch (`mypi/<id>`) and worktree under `~/.mypi/worktrees`, created from a fresh `origin/<default>`. Your main checkout is never modified.
- **Ship to draft PR:** stages and commits remaining changes (with an editable agent-suggested message), pushes `mypi/<id>`, and opens a draft PR via `gh`. Ship only pushes `mypi/` branches and never force-pushes or deletes remote branches.
- **Automatic cleanup & Archive:** a background PR watcher polls open PRs every 5 minutes. When a PR is merged or closed, the daemon retires the worktree to `~/.mypi/worktrees/.mypi-trash/` (locked for 7 days for safety), deletes the local branch only if its tip is backed up in the base or merged PR, and archives the read-only session while keeping its transcript. Manual **Archive** warns first if uncommitted or unpushed work exists.
- **Live OAuth sync:** reads `~/.pi/agent` (`auth.json`, `models-store.json`, `settings.json`), picks up out-of-band `pi auth login` updates live, and persists refreshed OAuth tokens atomically back to `auth.json` under a cross-process lock so rotated refresh tokens survive restarts.

### Guardrails (Level 1)
- The agent's shell strips `GH_*` / `GITHUB_*` tokens, points `GH_CONFIG_DIR` at an empty directory, and clears git `credential.helper` / `core.askPass`.
- A `beforeTool` bash hook blocks `git push`, `git credential*`, `gh auth`, `gh pr merge`, macOS keychain reads (`security find-*` / `dump-keychain`), and `unset` / `env -u` / `env -i` on protected variables.
- **Not a sandbox:** SSH keys, local files, and indirect shell invocations remain reachable. Protect default branches on GitHub with rulesets (no force-push, no deletion).

## Getting Started

**Requirements:**
- Node.js 22.19+, npm, `git`, and `gh` (`gh auth login` for Ship and PR watching)
- Pi models and credentials configured in `~/.pi/agent`
- For native Android builds: Android SDK and JDK 17+ (`JAVA_HOME`)

### 1. Start the daemon

```bash
npm ci
npm run server:start
```

The daemon loads your `~/.pi/agent` configuration (syncing refreshed OAuth tokens back to `auth.json`), stores sessions, worktrees, and tokens in `~/.mypi`, and prints a pairing QR code, LAN / Tailscale URLs, and bearer token.

> Log in to Pi separately on each machine rather than copying `auth.json` — rotating OAuth refresh tokens can log the other machine out.

### 2. Build and install the Android app

For everyday use, build a standalone release APK with no Metro dependency:

```bash
cd apps/mobile
EXPO_OFFLINE=1 npx expo run:android --variant release
```

Connect a phone with USB debugging enabled or use an emulator. The APK is written to `apps/mobile/android/app/build/outputs/apk/release/app-release.apk`.

### 3. Pair and start a session

Scan the daemon's QR code (or enter its URL and bearer token), pick a repository or folder, and start a task.

- The app saves each server under `MYPI_NAME` (defaulting to the hostname). To rename a saved server, change `MYPI_NAME`, restart the daemon, and scan its QR code again.
- Use a trusted LAN, Tailscale, or HTTPS; the bearer token grants full access to the daemon. USB `adb reverse` forwarding is for wired debugging only.

## Always-on Mac Setup (Optional)

To run MyPi continuously on a dedicated Mac (for example a Mac mini):

1. Clone this repository on that host (default: `~/services/mypi`), run `npm ci`, and run `pi` login + `gh auth login` on the machine itself.
2. Put host-specific overrides in `~/.mypi/daemon.env` (for example `MYPI_NAME=mini`, or custom `PATH` / `NVM_DIR`).
3. Install the LaunchAgent from inside the host's logged-in GUI session (so macOS Keychain access for `gh` works after reboot):

```bash
zsh scripts/mini/install-launchagent.sh
```

Logs are written to `~/Library/Logs/mypi/daemon.log`. The LaunchAgent and deploy script load `~/.mypi/daemon.env` and use nvm's `default` Node when present.

### Deploying from your laptop

```bash
npm run deploy:mini
```

`scripts/deploy-mini.sh` connects over SSH (`MYPI_MINI_HOST`, default `mac-mini`), fast-forwards the checkout (`MYPI_MINI_DIR`, default `services/mypi`), runs `npm ci` only when `package-lock.json` changed, restarts `dev.mypi.daemon` via `launchctl kickstart -k`, and waits for `/healthz`. Running sessions resume automatically.

## Environment Variables

| Variable | Default | Purpose |
|---|---|---|
| `MYPI_PORT` | `4780` | HTTP / SSE listening port (`4781` in `server:dev`) |
| `MYPI_HOST` | `0.0.0.0` | Bind address |
| `MYPI_DATA_DIR` | `~/.mypi` | Sessions, catalog, worktrees, and `token.txt` (`~/.mypi-dev` in `server:dev`) |
| `MYPI_NAME` | `os.hostname()` | Server display name shown in the pairing URI and mobile app |
| `MYPI_TOKEN` | `<dataDir>/token.txt` | Override the generated bearer token |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | Directory containing Pi `auth.json`, `models-store.json`, and `settings.json` |
| `MYPI_MINI_HOST` | `mac-mini` | SSH host alias used by `npm run deploy:mini` |
| `MYPI_MINI_DIR` | `services/mypi` | Checkout path on the always-on host used by `npm run deploy:mini` |

## Development

Run commands from the repository root:

```bash
npm run server:dev      # Watch-mode daemon on port 4781 with data in ~/.mypi-dev
npm run mobile:android  # Native debug build (requires Metro)
npm run mobile:start    # Expo Go preview (without Android background monitoring)
npm run mobile:ios      # iOS Simulator
npm run mobile:web      # Browser preview

npm run check           # Typecheck all workspaces (@mypi/shared, @mypi/server, @mypi/mobile)
npm test                # Run all workspace unit/integration tests
```

Launch scripts skip Expo metadata network requests. Native changes require rebuilding the app. After generating the Android project, run native monitor tests with:

```bash
cd apps/mobile/android
./gradlew :mypi-monitor:testDebugUnitTest
```

## Repository Layout

- `packages/shared` — wire protocol (`protocol.ts`), HTTP/SSE client (`client.ts`), and session reducer (`reducer.ts`).
- `packages/server` — durable session daemon (`harness-mgr.ts`, `routes.ts`), file-backed OAuth credential store (`auth-loader.ts`), Git diff/worktree/Ship services (`git-service.ts`, `worktree-service.ts`, `ship.ts`), and agent extensions (`extensions/pi-compat.ts`, `extensions/ask-user.ts`, `extensions/guard.ts`).
- `apps/mobile` — React Native / Expo client; `modules/mypi-monitor` contains the Android foreground monitoring service.
- `scripts` — `deploy-mini.sh` and `mini/` LaunchAgent scripts for an always-on Mac host.
