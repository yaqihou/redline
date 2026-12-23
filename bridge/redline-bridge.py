#!/usr/bin/env python3
# /// script
# requires-python = ">=3.10"
# ///
"""Redline bridge: send a review from the browser straight to your coding agent.

    python3 bridge/redline-bridge.py serve [--port 7339]     # or: uv run --script ...
    python3 bridge/redline-bridge.py token                   # the token to paste into Redline once
    python3 bridge/redline-bridge.py targets [--url URL]     # where a review can go (JSON)
    python3 bridge/redline-bridge.py send --to TARGET FILE   # send a prompt file yourself (or an agent)
    python3 bridge/redline-bridge.py config                  # where the config is, and an example
    python3 bridge/redline-bridge.py install-service         # Linux: start on demand (systemd socket)

Redline (the browser extension) posts the review, plus any instructions you
typed for this send, to this server on 127.0.0.1. The server delivers it to a
*target*, chosen in Redline's Send dialog:

  pane:<id>      an agent already running in a tmux pane (Claude Code, Codex, ...):
                 the prompt is pasted as one bracketed paste, then Enter
  msg:<name>:<id> a session of a messaging tool you configure ("messengers"): a CLI
                 that lists agent sessions as JSON and sends one a message
  launch:<name>  a new agent started for this review in the site's project folder:
                 in a new tmux window, or headless (claude -p, codex exec)

The browser only names a target; the commands come from this file and your
config, so a web page cannot make the bridge run anything. Every request but
/health needs the token (header X-Redline-Token), and requests from web pages
(an Origin other than chrome-extension://) are refused.

Endpoints (JSON):
    GET  /health                      {ok, version}
    GET  /targets?url=PAGE_URL        {project, suggested, targets: [{id, label, kind, group, detail, disabled?}]}
    POST /send                        {target, prompt, url?, title?, review?, submit?} -> job
    GET  /jobs/<id>                   a job: state (sent | running | done | failed), where, log tail
"""

from __future__ import annotations

import argparse
import fnmatch
import json
import os
import re
import secrets
import shlex
import shutil
import socket
import subprocess
import sys
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

VERSION = "0.1.0"
DEFAULT_PORT = 7339
MAX_BODY = 16 * 1024 * 1024
NAME = "redline-bridge"

# Commands of tmux panes that count as coding agents (pane_current_command).
AGENT_COMMANDS = ["claude", "codex", "opencode", "aider", "gemini", "goose", "amp", "crush", "cursor-agent", "qwen"]

# {prompt} the whole prompt, {prompt_file} the same in a file, {dir} the project folder,
# {id} the job id, {tmux_session} the session new windows open in.
# "tmux": true - runs in a new tmux window (the job is "sent" once it starts);
# otherwise headless: the job runs here until the command exits.
PRESET_LAUNCHERS = {
    "claude-window": {
        "label": "New Claude Code in a tmux window",
        "command": ["claude", "{prompt}"],
        "tmux": True,
    },
    "claude-headless": {
        "label": "Claude Code headless (claude -p, may edit files)",
        "command": ["claude", "-p", "--permission-mode", "acceptEdits", "{prompt}"],
    },
    "codex-window": {
        "label": "New Codex in a tmux window",
        "command": ["codex", "{prompt}"],
        "tmux": True,
    },
    "codex-headless": {
        "label": "Codex headless (codex exec, workspace-write sandbox)",
        "command": ["codex", "exec", "--sandbox", "workspace-write", "{prompt}"],
    },
}

DEFAULTS = {
    # Which site belongs to which project folder: [{"match": "http://localhost:4321/*", "dir": "~/code/blog"}].
    # "match" is a glob on the page URL (or a list of them); "target" optionally picks the default target.
    "projects": [],
    "default_target": "",
    "agent_commands": AGENT_COMMANDS,
    "all_panes": False,              # list every tmux pane, not only those running an agent
    "tmux": ["tmux"],                # e.g. ["tmux", "-L", "work"] for another tmux server
    "tmux_session": "redline",       # where new agent windows open (created if missing)
    "paste_delay": 0.6,              # seconds between the paste and Enter
    "messengers": {},                # tools that list agent sessions and message them (see MESSENGER_EXAMPLE)
    "jobs_dir": "~/.local/state/redline-bridge/jobs",
    "timeout_minutes": 60,           # headless jobs
    "launchers": {},                 # your own launchers, or overrides of the presets
}


# ============================================================
# CONFIG
# ============================================================

def home() -> Path:
    return Path(os.environ.get("REDLINE_BRIDGE_HOME") or Path.home() / ".config" / NAME)


def load_config() -> dict:
    cfg = json.loads(json.dumps(DEFAULTS))
    path = home() / "config.json"
    if path.exists():
        user = json.loads(path.read_text(encoding="utf-8"))
        cfg.update({k: v for k, v in user.items() if k != "launchers"})
        cfg["launchers"] = user.get("launchers") or {}
    launchers = {k: dict(v) for k, v in PRESET_LAUNCHERS.items()}
    for name, spec in cfg["launchers"].items():
        if spec is None:
            launchers.pop(name, None)  # "claude-headless": null hides a preset
        else:
            launchers[name] = spec
    cfg["launchers"] = launchers
    return cfg


def load_token() -> str:
    if os.environ.get("REDLINE_BRIDGE_TOKEN"):
        return os.environ["REDLINE_BRIDGE_TOKEN"]
    path = home() / "token"
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(secrets.token_urlsafe(24), encoding="utf-8")
        path.chmod(0o600)
    return path.read_text(encoding="utf-8").strip()


def project_for(cfg: dict, url: str) -> dict | None:
    for p in cfg.get("projects") or []:
        pats = p.get("match") or []
        if isinstance(pats, str):
            pats = [pats]
        if url and any(fnmatch.fnmatchcase(url, pat) for pat in pats):
            out = dict(p)
            if out.get("dir"):
                out["dir"] = str(Path(out["dir"]).expanduser())
            return out
    return None


# ============================================================
# TARGETS
# ============================================================

def tmux(cfg: dict, *args: str, input: str | None = None, check: bool = True) -> subprocess.CompletedProcess:
    return subprocess.run([*cfg["tmux"], *args], input=input, text=True, capture_output=True, check=check)


def panes(cfg: dict) -> list[dict]:
    if not shutil.which(cfg["tmux"][0]):
        return []
    fmt = "\t".join(["#{pane_id}", "#{session_name}:#{window_index}.#{pane_index}", "#{window_name}",
                     "#{pane_current_command}", "#{pane_current_path}"])
    res = tmux(cfg, "list-panes", "-a", "-F", fmt, check=False)
    if res.returncode != 0:
        return []
    out = []
    for line in res.stdout.splitlines():
        parts = line.split("\t")
        if len(parts) != 5:
            continue
        pid, where, wname, cmd, cwd = parts
        out.append({"pane": pid, "where": where, "window": wname, "command": cmd, "cwd": cwd})
    return out


# A messenger: a CLI that knows your agent sessions. "list" prints a JSON array of
# sessions; "fields" names the keys to read; "filter" keeps rows whose keys have these
# values; "send" delivers one message ({id}, {subject}, {prompt} filled in).
# A prompt over this many bytes goes to a messenger as a file: the message names the file (in the
# job's folder), with the instructions when they fit. Messaging tools tend to cap a message's body
# (8 KiB is common). A messenger's "max_prompt_bytes" overrides it; 0 sends everything inline.
DEFAULT_MAX_MESSAGE_BYTES = 6000
# An error that says the message was too long: retry with the file.
TOO_LONG = re.compile(r"too (long|large|big)|exceed|max(imum)?[ _-]?(size|length|bytes)|\b\d+ ?bytes\b|payload", re.I)
REVIEW_SPLIT = "\n\nThe review follows.\n\n"  # core/send.ts composePrompt


def file_pointer(prompt: str, path: str, budget: int) -> str:
    """The message that stands in for a long prompt: where the whole text is, and the
    instructions it starts with when they fit in the budget."""
    head = prompt.split(REVIEW_SPLIT, 1)[0] if REVIEW_SPLIT in prompt else ""
    lines = [f"The full review is too long for a message, so it is saved in a file: {path}",
             "Read that whole file and treat it as the request (it begins with the instructions, then the review)."]
    if head and len(head.encode("utf-8")) <= max(0, budget - 600):
        lines += ["", "The instructions it begins with:", "", head.strip()]
    return "\n".join(lines) + "\n"


MESSENGER_EXAMPLE = {
    "label": "Agent sessions (as a message)",
    "list": ["mytool", "sessions", "--json"],
    "fields": {"id": "address", "title": "title", "cwd": "cwd", "detail": ["harness", "status"]},
    "filter": {"connected": True},
    "send": ["mytool", "send", "{id}", "{subject}", "-m", "{prompt}"],
    # "max_prompt_bytes": 6000,  # longer prompts go as a file ({prompt_file} names it too)
}


def messenger_sessions(name: str, spec: dict) -> list[dict]:
    argv = spec.get("list") or []
    if not argv or not shutil.which(argv[0]):
        return []
    try:
        res = subprocess.run(argv, text=True, capture_output=True, timeout=5)
        rows = json.loads(res.stdout or "[]")
    except (subprocess.SubprocessError, json.JSONDecodeError, OSError):
        return []
    f = {"id": "id", "title": "title", "cwd": "cwd", "detail": [], **(spec.get("fields") or {})}
    out = []
    for r in rows if isinstance(rows, list) else []:
        if not isinstance(r, dict) or not r.get(f["id"]):
            continue
        if any(r.get(k) != v for k, v in (spec.get("filter") or {}).items()):
            continue
        detail = [str(r.get(k)) for k in (f["detail"] if isinstance(f["detail"], list) else [f["detail"]]) if r.get(k)]
        out.append({"id": str(r[f["id"]]), "title": str(r.get(f["title"]) or ""), "cwd": str(r.get(f["cwd"]) or ""),
                    "detail": " · ".join(detail)})
    return out


def short_path(p: str) -> str:
    h = str(Path.home())
    return "~" + p[len(h):] if p == h or p.startswith(h + "/") else p


def within(path: str, folder: str) -> bool:
    try:
        return Path(path).resolve().is_relative_to(Path(folder).resolve())
    except (OSError, ValueError):
        return False


def targets(cfg: dict, url: str = "") -> dict:
    project = project_for(cfg, url)
    pdir = (project or {}).get("dir") or ""
    out: list[dict] = []
    agents = set(cfg.get("agent_commands") or [])
    for p in panes(cfg):
        if not cfg.get("all_panes") and p["command"] not in agents:
            continue
        out.append({"id": f"pane:{p['pane']}", "kind": "pane", "group": "Running in tmux",
                    "label": f"{p['command']} · {Path(p['cwd']).name or p['cwd']}  ({p['where']})",
                    "detail": short_path(p["cwd"]), "cwd": p["cwd"], "in_project": bool(pdir) and within(p["cwd"], pdir)})
    for name, spec in (cfg.get("messengers") or {}).items():
        for s in messenger_sessions(name, spec):
            title = f" · {s['title']}" if s["title"] else ""
            out.append({"id": f"msg:{name}:{s['id']}", "kind": "msg", "group": spec.get("label") or name,
                        "label": f"{s['id']}{title}", "detail": s["detail"], "cwd": s["cwd"],
                        "in_project": bool(pdir and s["cwd"]) and within(s["cwd"], pdir)})
    for name, spec in cfg["launchers"].items():
        t = {"id": f"launch:{name}", "kind": "launch", "group": "Start a new agent",
             "label": spec.get("label") or name, "detail": short_path(pdir) if pdir else ""}
        if not pdir:
            t["disabled"] = "No project folder for this site: add it to the bridge's config.json (projects)"
        out.append(t)
    # Within each group (kept in order), what works in this site's project comes first
    order = {g: i for i, g in enumerate(dict.fromkeys(t["group"] for t in out))}
    out.sort(key=lambda t: (order[t["group"]], not t.get("in_project")))
    ids = {t["id"] for t in out if not t.get("disabled")}
    suggested = ""
    want = (project or {}).get("target") or cfg.get("default_target") or ""
    if want and (want in ids or f"launch:{want}" in ids):
        suggested = want if want in ids else f"launch:{want}"
    if not suggested:
        hit = next((t for t in out if t.get("in_project") and t["kind"] == "pane"), None)
        suggested = hit["id"] if hit else ""
    return {"project": project, "suggested": suggested, "targets": out}


# ============================================================
# JOBS
# ============================================================

class Jobs:
    def __init__(self, cfg: dict):
        self.cfg = cfg
        self.dir = Path(cfg["jobs_dir"]).expanduser()
        self.dir.mkdir(parents=True, exist_ok=True)
        self.lock = threading.Lock()
        self.running = 0

    def path(self, job_id: str) -> Path:
        if not re.fullmatch(r"[a-z0-9]{12}", job_id):
            raise KeyError(job_id)
        return self.dir / job_id

    def write(self, job_id: str, **changes) -> dict:
        with self.lock:
            p = self.path(job_id) / "status.json"
            state = json.loads(p.read_text(encoding="utf-8")) if p.exists() else {}
            state.update(changes, updated=time.time())
            p.write_text(json.dumps(state, indent=2), encoding="utf-8")
            return state

    def read(self, job_id: str) -> dict:
        p = self.path(job_id) / "status.json"
        if not p.exists():
            raise KeyError(job_id)
        state = json.loads(p.read_text(encoding="utf-8"))
        log = self.path(job_id) / "log.txt"
        if log.exists():
            state["log_tail"] = log.read_text(encoding="utf-8", errors="replace")[-2000:]
        return state

    def send(self, body: dict) -> dict:
        target = str(body.get("target") or "")
        prompt = str(body.get("prompt") or "").strip()
        url = str(body.get("url") or "")
        if not prompt:
            raise ValueError("the prompt is empty")
        if not re.fullmatch(r"(pane:%\d+|msg:[\w.-]+:[\w.@/:-]+|launch:[\w.-]+)", target):
            raise ValueError(f"unknown target '{target}'")
        job_id = uuid.uuid4().hex[:12]
        jd = self.path(job_id)
        jd.mkdir(parents=True)
        (jd / "prompt.md").write_text(prompt + "\n", encoding="utf-8")
        if body.get("review") is not None:
            (jd / "review.json").write_text(json.dumps(body["review"], indent=2), encoding="utf-8")
        self.write(job_id, id=job_id, target=target, url=url, title=str(body.get("title") or ""),
                   state="sending", created=time.time(), prompt_file=str(jd / "prompt.md"))
        kind, _, ref = target.partition(":")
        try:
            if kind == "pane":
                return self._paste(job_id, ref, prompt, body.get("submit", True) is not False)
            if kind == "msg":
                return self._message(job_id, ref, prompt, str(body.get("title") or url or "page"))
            return self._launch(job_id, ref, prompt, url)
        except subprocess.CalledProcessError as e:
            msg = (e.stderr or e.stdout or str(e)).strip()
            self.write(job_id, state="failed", error=msg)
            raise ValueError(msg) from e

    def _paste(self, job_id: str, pane: str, prompt: str, submit: bool) -> dict:
        known = {p["pane"]: p for p in panes(self.cfg)}
        if pane not in known:
            raise ValueError(f"tmux pane {pane} is gone; refresh the targets")
        buf = f"redline-{job_id}"
        tmux(self.cfg, "load-buffer", "-b", buf, "-", input=prompt.rstrip())  # Enter is ours to press
        # -p: bracketed paste, so the agent takes the whole text as one paste (newlines don't submit)
        tmux(self.cfg, "paste-buffer", "-p", "-d", "-b", buf, "-t", pane)
        if submit:
            time.sleep(float(self.cfg.get("paste_delay") or 0.6))
            tmux(self.cfg, "send-keys", "-t", pane, "Enter")
        p = known[pane]
        return self.write(job_id, state="sent", submitted=submit,
                          where=f"{p['command']} in tmux pane {p['where']} ({short_path(p['cwd'])})")

    def _message(self, job_id: str, ref: str, prompt: str, title: str) -> dict:
        name, _, sid = ref.partition(":")
        spec = (self.cfg.get("messengers") or {}).get(name)
        if not spec or not spec.get("send"):
            raise ValueError(f"unknown messenger '{name}'")
        prompt_file = str(self.path(job_id) / "prompt.md")
        limit = int(spec.get("max_prompt_bytes", DEFAULT_MAX_MESSAGE_BYTES) or 0)
        as_file = bool(limit) and len(prompt.encode("utf-8")) > limit

        def deliver(body: str) -> subprocess.CompletedProcess:
            values = {"id": sid, "subject": f"Redline review: {title}"[:120], "prompt": body, "prompt_file": prompt_file}
            argv = [part.format(**values) for part in spec["send"]]
            return subprocess.run(argv, text=True, capture_output=True, timeout=30)

        res = deliver(file_pointer(prompt, prompt_file, limit) if as_file else prompt)
        err = (res.stderr or res.stdout).strip()
        if res.returncode != 0 and not as_file and TOO_LONG.search(err):
            # The tool has a smaller limit than configured: send the file instead.
            as_file = True
            res = deliver(file_pointer(prompt, prompt_file, 2000))
            err = (res.stderr or res.stdout).strip()
        if res.returncode != 0:
            raise ValueError(err or f"{spec['send'][0]} failed")
        where = f"message to {sid} ({spec.get('label') or name})" + (" as a file (long review)" if as_file else "")
        return self.write(job_id, state="sent", where=where, as_file=as_file, output=res.stdout.strip()[-2000:])

    def _launch(self, job_id: str, name: str, prompt: str, url: str) -> dict:
        spec = self.cfg["launchers"].get(name)
        if not spec:
            raise ValueError(f"unknown launcher '{name}'")
        project = project_for(self.cfg, url)
        pdir = (project or {}).get("dir")
        if not pdir or not Path(pdir).is_dir():
            raise ValueError("no project folder for this site: add it to the bridge's config.json (projects)")
        jd = self.path(job_id)
        session = self.cfg["tmux_session"]
        values = {"prompt": prompt, "prompt_file": str(jd / "prompt.md"), "dir": pdir, "id": job_id,
                  "tmux_session": session}
        command = spec["command"]
        if isinstance(command, str):
            command = shlex.split(command)
        argv = [part.format(**values) for part in command]
        if spec.get("tmux"):
            if tmux(self.cfg, "has-session", "-t", session, check=False).returncode != 0:
                tmux(self.cfg, "new-session", "-d", "-s", session, "-c", pdir)
            tmux(self.cfg, "new-window", "-d", "-t", f"{session}:", "-n", f"redline-{job_id[:6]}", "-c", pdir, *argv)
            return self.write(job_id, state="sent", where=f"new tmux window redline-{job_id[:6]} in session {session} "
                                                          f"(tmux attach -t {session})")
        log = open(jd / "log.txt", "w", encoding="utf-8")
        proc = subprocess.Popen(argv, cwd=pdir, stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
        state = self.write(job_id, state="running", where=f"headless in {short_path(pdir)}", pid=proc.pid)
        threading.Thread(target=self._wait, args=(job_id, proc, log), daemon=True).start()
        return state

    def _wait(self, job_id: str, proc: subprocess.Popen, log):
        with self.lock:
            self.running += 1
        try:
            code = proc.wait(timeout=60 * float(self.cfg["timeout_minutes"]))
            self.write(job_id, state="done" if code == 0 else "failed", exit_code=code)
        except subprocess.TimeoutExpired:
            proc.terminate()
            self.write(job_id, state="failed", error="timed out")
        finally:
            log.close()
            with self.lock:
                self.running -= 1


# ============================================================
# HTTP
# ============================================================

LAST_REQUEST = [time.time()]


def make_handler(jobs: Jobs, token: str):
    class Handler(BaseHTTPRequestHandler):
        server_version = f"{NAME}/{VERSION}"

        def handle_one_request(self):
            LAST_REQUEST[0] = time.time()
            super().handle_one_request()

        def log_message(self, format, *args):  # noqa: A002 - the base class's name
            sys.stderr.write("[bridge] " + (format % args) + "\n")

        def cors(self):
            origin = self.headers.get("Origin") or ""
            if origin.startswith("chrome-extension://"):
                self.send_header("Access-Control-Allow-Origin", origin)
                self.send_header("Vary", "Origin")

        def send(self, status: int, body):
            data = json.dumps(body).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.cors()
            self.end_headers()
            self.wfile.write(data)

        def allowed(self) -> bool:
            """Only the extension (or a local client with no Origin), with the token."""
            origin = self.headers.get("Origin")
            if origin and not origin.startswith("chrome-extension://"):
                self.send(403, {"error": "requests from web pages are refused"})
                return False
            if not secrets.compare_digest(self.headers.get("X-Redline-Token") or "", token):
                self.send(401, {"error": "token required (X-Redline-Token): see `redline-bridge.py token`"})
                return False
            return True

        def do_OPTIONS(self):  # noqa: N802 - CORS preflight
            self.send_response(204)
            self.cors()
            self.send_header("Access-Control-Allow-Methods", "GET, POST")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, X-Redline-Token")
            self.send_header("Access-Control-Max-Age", "600")
            self.end_headers()

        def do_GET(self):  # noqa: N802
            u = urlparse(self.path)
            if u.path == "/health":
                return self.send(200, {"ok": True, "version": VERSION, "name": NAME})
            if not self.allowed():
                return None
            cfg = load_config()  # re-read: edits to config.json apply without a restart
            jobs.cfg = cfg
            if u.path == "/targets":
                return self.send(200, targets(cfg, (parse_qs(u.query).get("url") or [""])[0]))
            m = re.fullmatch(r"/jobs/([a-z0-9]{12})", u.path)
            if m:
                try:
                    return self.send(200, jobs.read(m.group(1)))
                except KeyError:
                    return self.send(404, {"error": "no such job"})
            return self.send(404, {"error": "not found"})

        def do_POST(self):  # noqa: N802
            u = urlparse(self.path)
            if not self.allowed():
                return None
            if u.path != "/send":
                return self.send(404, {"error": "not found"})
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0 or length > MAX_BODY:
                return self.send(413, {"error": f"body must be 1 byte to {MAX_BODY // 2**20} MiB"})
            try:
                body = json.loads(self.rfile.read(length))
                jobs.cfg = load_config()
                return self.send(201, jobs.send(body))
            except (ValueError, json.JSONDecodeError) as e:
                return self.send(400, {"error": str(e)})

    return Handler


# systemd hands over the listening socket as file descriptor 3 (sd_listen_fds(3)); None when started by hand
def inherited_socket() -> socket.socket | None:
    if os.environ.get("LISTEN_PID") not in (str(os.getpid()), str(os.getppid())):
        return None
    if int(os.environ.get("LISTEN_FDS") or 0) < 1:
        return None
    try:
        sock = socket.socket(fileno=3)
    except OSError:
        return None
    return sock if sock.type == socket.SOCK_STREAM else None


def exit_when_idle(server, jobs: Jobs, minutes: float):
    def watch():
        while True:
            time.sleep(15)
            with jobs.lock:
                busy = jobs.running > 0
            if not busy and time.time() - LAST_REQUEST[0] > minutes * 60:
                print(f"[bridge] idle for {minutes:g} min, exiting (the socket starts it again)", flush=True)
                server.shutdown()
                return
    threading.Thread(target=watch, daemon=True).start()


def serve(args):
    token = load_token()
    cfg = load_config()
    jobs = Jobs(cfg)
    inherited = inherited_socket()
    port = inherited.getsockname()[1] if inherited else args.port
    handler = make_handler(jobs, token)
    if inherited:
        server = ThreadingHTTPServer(("127.0.0.1", port), handler, bind_and_activate=False)
        server.socket.close()
        server.socket = inherited
        server.server_address = inherited.getsockname()
    else:
        server = ThreadingHTTPServer(("127.0.0.1", port), handler)
    idle = args.idle_exit if args.idle_exit is not None else (30 if inherited else 0)
    if idle > 0:
        exit_when_idle(server, jobs, idle)
    print(f"[bridge] Redline bridge {VERSION} on http://127.0.0.1:{port}/ "
          f"({'socket-activated' if inherited else 'started by hand'})", flush=True)
    print(f"[bridge] config: {home() / 'config.json'}  jobs: {jobs.dir}", flush=True)
    if not inherited:
        print(f"[bridge] token: {token}  (paste it once into Redline: Help & guide -> Send to your agent)", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


# ============================================================
# CLI
# ============================================================

EXAMPLE = {
    "projects": [{"match": ["http://localhost:4321/*", "https://myblog.example/*"], "dir": "~/code/blog"}],
    "tmux_session": "redline",
    "launchers": {"claude-headless": None},
}


def cli_targets(args):
    print(json.dumps(targets(load_config(), args.url or ""), indent=2))


def cli_send(args):
    prompt = sys.stdin.read() if args.file == "-" else Path(args.file).read_text(encoding="utf-8")
    if args.instructions:
        prompt = args.instructions.strip() + "\n\n" + prompt
    state = Jobs(load_config()).send({"target": args.to, "prompt": prompt, "url": args.url or "",
                                      "submit": not args.no_enter})
    print(json.dumps(state, indent=2))


def cli_config(_args):
    path = home() / "config.json"
    print(f"config: {path} ({'exists' if path.exists() else 'not created yet'})")
    print(f"token:  {home() / 'token'}")
    print("\nExample config.json (every key is optional):")
    print(json.dumps(EXAMPLE, indent=2))
    print("\nA messenger (under \"messengers\": {\"<name>\": ...}):")
    print(json.dumps(MESSENGER_EXAMPLE, indent=2))
    print("\nLaunchers (built in; add your own the same way, or set one to null to hide it):")
    print(json.dumps(PRESET_LAUNCHERS, indent=2))


UNIT_DIR = Path(os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config") / "systemd" / "user"
TOOLS = ["uv", "python3", "claude", "codex", "tmux", "node"]


def run(*cmd, check=True):
    return subprocess.run(cmd, check=check, text=True, capture_output=True)


def cli_install(args):
    folders: list[str] = []
    for tool in TOOLS:
        found = shutil.which(tool)
        if found and str(Path(found).parent) not in folders:
            folders.append(str(Path(found).parent))
    for d in ("/usr/local/bin", "/usr/bin", "/bin"):
        if d not in folders:
            folders.append(d)
    script = Path(__file__).resolve()
    files = {
        f"{NAME}.socket": f"""[Unit]
Description=Redline bridge socket (starts the bridge on the first request)

[Socket]
ListenStream=127.0.0.1:{args.port}
Accept=no

[Install]
WantedBy=sockets.target
""",
        f"{NAME}.service": f"""[Unit]
Description=Redline bridge (browser review -> coding agent), socket-activated
Requires={NAME}.socket
After={NAME}.socket

[Service]
Type=simple
Environment=PATH={':'.join(folders)}
ExecStart={sys.executable} {script} serve --idle-exit {args.idle:g}
""",
    }
    if args.dry_run:
        for name, text in files.items():
            print(f"# {UNIT_DIR / name}\n{text}")
        return
    UNIT_DIR.mkdir(parents=True, exist_ok=True)
    for name, text in files.items():
        (UNIT_DIR / name).write_text(text, encoding="utf-8")
        print(f"wrote {UNIT_DIR / name}")
    run("systemctl", "--user", "daemon-reload")
    run("systemctl", "--user", "enable", f"{NAME}.socket")
    run("systemctl", "--user", "restart", f"{NAME}.socket")
    load_token()
    print(f"listening on 127.0.0.1:{args.port}; the bridge starts on the first request and exits "
          f"after {args.idle:g} idle minutes. Logs: journalctl --user -u {NAME}.service -f")


def cli_uninstall(_args):
    run("systemctl", "--user", "disable", "--now", f"{NAME}.socket", check=False)
    run("systemctl", "--user", "stop", f"{NAME}.service", check=False)
    for name in (f"{NAME}.socket", f"{NAME}.service"):
        p = UNIT_DIR / name
        if p.exists():
            p.unlink()
            print(f"removed {p}")
    run("systemctl", "--user", "daemon-reload")


def cli_status(_args):
    for unit in (f"{NAME}.socket", f"{NAME}.service"):
        print(f"{unit:24} {run('systemctl', '--user', 'is-active', unit, check=False).stdout.strip()}")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd")
    p = sub.add_parser("serve", help="run the bridge (default)")
    p.add_argument("--port", type=int, default=int(os.environ.get("PORT") or DEFAULT_PORT))
    p.add_argument("--idle-exit", type=float, help="exit after this many idle minutes (default: 30 when socket-activated)")
    p.set_defaults(fn=serve)
    sub.add_parser("token", help="print the token (creates it on first use)").set_defaults(fn=lambda a: print(load_token()))
    p = sub.add_parser("targets", help="list where a review can go, as JSON")
    p.add_argument("--url", help="the page URL (picks the project folder)")
    p.set_defaults(fn=cli_targets)
    p = sub.add_parser("send", help="send a prompt file (- for stdin) to a target")
    p.add_argument("file")
    p.add_argument("--to", required=True, help="a target id from `targets`, e.g. pane:%%3 or launch:claude-window")
    p.add_argument("--url", help="the page URL (for launchers: picks the project folder)")
    p.add_argument("--instructions", "-m", help="text to put before the file's content")
    p.add_argument("--no-enter", action="store_true", help="paste into the pane without pressing Enter")
    p.set_defaults(fn=cli_send)
    sub.add_parser("config", help="show where the config is, with an example").set_defaults(fn=cli_config)
    p = sub.add_parser("install-service", help="Linux/systemd: listen on the port, start the bridge on demand")
    p.add_argument("--port", type=int, default=DEFAULT_PORT)
    p.add_argument("--idle", type=float, default=30, help="idle minutes before the bridge exits")
    p.add_argument("--dry-run", action="store_true")
    p.set_defaults(fn=cli_install)
    sub.add_parser("uninstall-service", help="stop and remove the systemd units").set_defaults(fn=cli_uninstall)
    sub.add_parser("status", help="is the systemd socket listening, is the bridge running").set_defaults(fn=cli_status)
    args = ap.parse_args()
    if not args.cmd:
        args = ap.parse_args(["serve", *sys.argv[1:]])
    try:
        args.fn(args)
    except ValueError as e:
        sys.exit(f"error: {e}")


if __name__ == "__main__":
    main()
