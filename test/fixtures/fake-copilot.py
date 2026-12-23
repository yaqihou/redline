#!/usr/bin/env python3
"""A stand-in for GitHub's Copilot language server (JSON-RPC over stdio), for the tests.

fake-copilot.py STATE_DIR: signed in once STATE_DIR/signed-in exists (finishing the device
flow creates it); every message is logged to STATE_DIR/log.jsonl.
"""
import json
import sys
import time
from pathlib import Path

state = Path(sys.argv[1])
text = ""


def reply(rid, result):
    data = json.dumps({"jsonrpc": "2.0", "id": rid, "result": result}).encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(data) + data)
    sys.stdout.buffer.flush()


while True:
    length = 0
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            sys.exit(0)
        if not line.strip():
            break
        if line.lower().startswith(b"content-length:"):
            length = int(line.split(b":")[1])
    msg = json.loads(sys.stdin.buffer.read(length))
    method, params = msg.get("method"), msg.get("params") or {}
    with open(state / "log.jsonl", "a") as f:
        f.write(json.dumps({"method": method, "params": params}) + "\n")
    if method == "textDocument/didOpen":
        text = params["textDocument"]["text"]
    elif method == "textDocument/didChange":
        text = params["contentChanges"][0]["text"]
    if "id" not in msg:
        continue
    result = None
    if method == "initialize":
        result = {"capabilities": {"inlineCompletionProvider": {}}}
    elif method == "checkStatus":
        result = {"status": "OK", "user": "sam"} if (state / "signed-in").exists() else {"status": "NotSignedIn"}
    elif method == "signIn":
        result = {"status": "PromptUserDeviceFlow", "userCode": "ABCD-1234", "verificationUri": "https://github.com/login/device",
                  "command": {"command": "github.copilot.finishDeviceFlow", "arguments": []}}
    elif method == "workspace/executeCommand" and params.get("command") == "github.copilot.finishDeviceFlow":
        time.sleep(1)
        (state / "signed-in").touch()
    elif method == "textDocument/inlineCompletion":
        # Like the real one: the whole line again, the suggestion, and what follows the cursor.
        pos = params["position"]
        line = text.split("\n")[pos["line"]]
        cut = len(line.encode("utf-16-le")[:pos["character"] * 2].decode("utf-16-le"))
        result = {"items": [{"insertText": line[:cut] + " as suggested" + line[cut:],
                             "range": {"start": {"line": pos["line"], "character": 0},
                                       "end": {"line": pos["line"], "character": len(line.encode("utf-16-le")) // 2}},
                             "command": {"command": "github.copilot.didAcceptCompletionItem", "arguments": ["fake-1"]}}]}
    reply(msg["id"], result)
