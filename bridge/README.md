# Redline bridge

Send a review from Redline straight to a coding agent on your computer, with instructions for
this send, instead of copying and pasting it.

```
Redline (browser) ── Send (Shift+S): target + instructions + review
  └─▶ bridge on 127.0.0.1:7339 (token) ── delivers it:
        pane:%3            paste into an agent already running in tmux (Claude Code, Codex, …), then Enter
        msg:<name>:<id>    a message through a messaging tool you configure ("messengers")
        launch:<name>      a new agent in the site's project folder: tmux window or headless
```

One Python file, standard library only (Python 3.10+). Linux and macOS (tmux); the HTTP part runs
anywhere.

## Set up

```bash
python3 bridge/redline-bridge.py serve          # foreground; prints the token (port 7339, --port to change)
python3 bridge/redline-bridge.py token          # print the token again
```

In Chrome: Redline's **⋯ → Help & guide → Send to agent** (or the extension's Options): paste the
token, press **Connect**, and allow access to `127.0.0.1` when Chrome asks.

**Start on demand (Linux, systemd):** instead of keeping it running,

```bash
python3 bridge/redline-bridge.py install-service   # systemd listens on 127.0.0.1:7339, starts the bridge
                                                   # on the first request, stops it after 30 idle minutes
python3 bridge/redline-bridge.py status
python3 bridge/redline-bridge.py uninstall-service
journalctl --user -u redline-bridge.service -f     # its log
```

Run `install-service` again after moving the file or installing new agent CLIs (the service gets
the `PATH` it was installed with).

## Config

`~/.config/redline-bridge/config.json` (`$REDLINE_BRIDGE_HOME` to move it). Every key is
optional; `python3 bridge/redline-bridge.py config` prints an example and the built-in launchers.
Changes apply on the next request, no restart.

```json
{
  "projects": [
    { "match": ["http://localhost:4321/*", "https://myblog.example/*"], "dir": "~/code/blog" },
    { "match": "http://localhost:5173/*", "dir": "~/code/shop", "target": "launch:claude-window" }
  ],
  "tmux_session": "redline",
  "launchers": {
    "claude-headless": null,
    "claude-plan": {
      "label": "Claude Code, plan mode, new tmux window",
      "command": ["claude", "--permission-mode", "plan", "{prompt}"],
      "tmux": true
    }
  }
}
```

| Key | Default | What it does |
|---|---|---|
| `projects` | `[]` | Which site belongs to which folder: `match` is a glob on the page URL (or a list), `dir` the project. New agents start there; tmux panes inside it are marked ★ and preselected. `target` picks a default. |
| `agent_commands` | claude, codex, opencode, aider, gemini, … | tmux panes whose running command is one of these are listed. |
| `all_panes` | `false` | List every tmux pane instead. |
| `tmux` | `["tmux"]` | The tmux command, e.g. `["tmux", "-L", "work"]` for another server. |
| `tmux_session` | `redline` | Where new agent windows open (created if missing). |
| `paste_delay` | `0.6` | Seconds between the paste and Enter. |
| `messengers` | `{}` | Tools that know your agent sessions: a CLI that lists them as JSON and sends one a message (below). |
| `default_target` | | A target id to preselect when nothing else applies. |
| `jobs_dir` | `~/.local/state/redline-bridge/jobs` | Each send is kept here: `prompt.md`, `review.json`, `status.json`, and the log of headless runs. |
| `timeout_minutes` | `60` | Headless runs are stopped after this. |
| `launchers` | | Your own launchers, or overrides of the built-in ones (`null` hides one). |

Launcher placeholders: `{prompt}` (the whole prompt), `{prompt_file}`, `{dir}`, `{id}`,
`{tmux_session}`. With `"tmux": true` the command runs in a new tmux window in `{dir}`; without it,
headless in `{dir}` until it exits.

Built in: `claude-window`, `claude-headless` (`claude -p --permission-mode acceptEdits`),
`codex-window`, `codex-headless` (`codex exec --sandbox workspace-write`).

### Messengers

If you run a tool that keeps track of your agent sessions and can message them, Redline can list
its sessions and send the review as a message instead of pasting it:

```json
{
  "messengers": {
    "mytool": {
      "label": "Agent sessions (as a message)",
      "list": ["mytool", "sessions", "--json"],
      "fields": { "id": "address", "title": "title", "cwd": "cwd", "detail": ["harness", "status"] },
      "filter": { "connected": true },
      "send": ["mytool", "send", "{id}", "{subject}", "-m", "{prompt}"]
    }
  }
}
```

`list` must print a JSON array of objects; `fields` names the keys to read (`id` is required; a
session whose `cwd` is in the site's project is marked ★); `filter` keeps rows whose keys have these
values; `send` gets `{id}`, `{subject}`, `{prompt}` and `{prompt_file}` (the same text, saved in the
job's folder).

Messaging tools usually cap the size of a message. A prompt over `max_prompt_bytes` (default 6000;
`0` turns this off) is not sent inline: the message names the file that holds it, with your
instructions when they fit, and the agent reads the file. The same happens when the tool refuses a
message as too long. The agent runs on this machine, so it can read the file directly; the
browser never needs to write anywhere.

## Copilot suggestions (optional)

The bridge can also ask GitHub Copilot how to go on while you type in Redline. An extension can't run a
program, so the bridge runs GitHub's own
[Copilot language server](https://github.com/github/copilot-language-server-release), the one editors use.
It starts on the first request, and only if you installed it:

```bash
npm install -g @github/copilot-language-server
python3 bridge/redline-bridge.py copilot login            # shows a code to enter at GitHub (Redline can do this too)
python3 bridge/redline-bridge.py copilot status           # {"state": "ready", ...}
python3 bridge/redline-bridge.py copilot try "Static sites are fast because"
```

Then turn it on in Redline: **⋯ → Copilot suggestions while typing…**. With `install-service`, run that again
first, so the service finds the new command. An editor's Copilot plugin may have signed you in already.
To run it another way, set the command in the config:

```json
{ "copilot": { "command": ["npx", "-y", "@github/copilot-language-server", "--stdio"] } }
```

**This sends text to GitHub**: at most 4,000 characters before the cursor and 1,000 after it for each request,
under your account and GitHub's terms. Nothing is sent unless you turned it on in Redline or run `try`.

## What the agent receives

Your instructions for this send, then the review in Redline's Markdown export (the same text as
**Copy**); or the instructions alone with the page's title and URL. Into a tmux pane it is pasted as
one bracketed paste, so newlines don't submit early; then Enter (untick **Press Enter after pasting**
to check it first).

## From the command line (and for agents)

The same delivery, without the browser:

```bash
python3 bridge/redline-bridge.py targets --url http://localhost:4321/   # JSON: targets, suggested, project
python3 bridge/redline-bridge.py send review.md --to pane:%3 -m "Plan first."
echo "Fix the footer on mobile" | python3 bridge/redline-bridge.py send - --to launch:claude-window --url http://localhost:4321/
```

HTTP API (every call but `/health` needs the header `X-Redline-Token`):

| | |
|---|---|
| `GET /health` | `{ok, version}` |
| `GET /targets?url=PAGE` | `{project, suggested, targets: [{id, kind, group, label, detail, disabled?, in_project?}]}` |
| `POST /send` | `{target, prompt, url?, title?, review?, submit?}` → the job |
| `GET /jobs/<id>` | `{state: sent \| running \| done \| failed, where, error?, log_tail?}` |
| `GET /copilot` | `{state: ready \| signed-out \| no-access \| missing \| error, user?, message?}` |
| `POST /copilot/login` | `{}` → `{user_code, url}`; ask `/copilot` until it says `ready` |
| `POST /complete` | `{before, after?}` → `{text, id}` (`text` is empty when there is nothing to suggest) |
| `POST /complete/accept` | `{id}`: the suggestion was used |

## Safety

- Listens on `127.0.0.1` only. Every request but `/health` needs the token (created on first run,
  file mode 600). Requests with a web page's `Origin` are refused, so a site you visit can't use it.
- The browser only names a target. What runs comes from this file and your config; the prompt is
  passed as data (tmux paste buffer, one argv entry), never through a shell.
- A pasted prompt is typed into whatever runs in that pane: pick the pane, not a shell, and keep
  **Press Enter after pasting** off if in doubt.
- Headless launchers run an agent that can edit files in the project folder without asking. Hide
  them (`"claude-headless": null`) if you don't want that.
