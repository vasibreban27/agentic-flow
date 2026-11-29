"""Read-only Codex 0.172.0 hook preflight. Never sends a model turn or changes trust."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import select
import subprocess
import time


def inspect_hooks(cwd):
    base = Path.home() / ".local/share/agentic-flow/m0"
    binary = base / "toolchain-22.23.5-2.1.332-0.172.0/bin"
    env = {"PATH": str(binary) + ":/usr/bin:/bin", "HOME": str(Path.home()),
           "CODEX_HOME": str(base / "auth/codex"), "LANG": "C.UTF-8"}
    # Invoke the pinned native executable directly, avoiding an npm-wrapper child
    # that could outlive its launcher. Stay in the caller's cancellable group.
    native = binary.parent / "codex-package/node_modules/@openai/codex-linux-x64/vendor/x86_64-unknown-linux-musl/bin/codex"
    # hooks/list is also a UI listing: a trusted entry alone must not substitute
    # for the runtime's global feature enablement.
    features = subprocess.run([str(native), "features", "list"], cwd=cwd, env=env,
                              capture_output=True, text=True, check=True, timeout=5)
    if len(features.stdout.encode()) > 65536:
        raise RuntimeError("Feature preflight exceeds size limit")
    feature_enabled = re.search(r"(?m)^hooks\s+\S+\s+true\s*$", features.stdout) is not None
    child = subprocess.Popen([str(native), "app-server", "--stdio"], cwd=cwd,
                             env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                             stderr=subprocess.PIPE)

    def send(value):
        child.stdin.write((json.dumps(value) + "\n").encode())
        child.stdin.flush()

    buffer = b""
    size = 0
    streams = [child.stdout, child.stderr]
    deadline = time.monotonic() + 20
    try:
        send({"id": 1, "method": "initialize", "params": {
            "clientInfo": {"name": "agentic_flow_m0", "version": "0.1.0"},
            "capabilities": {"experimentalApi": True}}})
        while time.monotonic() < deadline:
            ready, _, _ = select.select(streams, [], [], 0.5)
            for stream in ready:
                chunk = os.read(stream.fileno(), 65536)
                size += len(chunk)
                if size > 1048576:
                    raise RuntimeError("Hook preflight response exceeds size limit")
                if not chunk:
                    streams.remove(stream)
                    if stream is child.stdout:
                        raise RuntimeError("Hook preflight server closed")
                    continue
                if stream is child.stderr:
                    continue
                buffer += chunk
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    event = json.loads(line)
                    if event.get("id") in (1, 2) and "error" in event:
                        raise RuntimeError("Native hook preflight request failed")
                    if event.get("id") == 1:
                        send({"method": "initialized", "params": {}})
                        send({"id": 2, "method": "hooks/list", "params": {"cwds": [cwd]}})
                    if event.get("id") == 2:
                        return sanitize(event["result"], feature_enabled)
        raise RuntimeError("Hook preflight timeout")
    finally:
        child.kill()
        child.wait(timeout=5)


def sanitize(response, feature_enabled=False):
    # No config/read, auth files, raw commands, hook output or transcripts.
    return [{"cwd": entry["cwd"], "featureEnabled": feature_enabled,
             "warnings": len(entry["warnings"]), "errors": len(entry["errors"]),
             "hooks": [{**{key: hook.get(key) for key in (
                 "key", "eventName", "handlerType", "matcher", "enabled", "currentHash",
                 "trustStatus", "sourcePath", "source")},
                 "commandHash": hashlib.sha256(hook.get("command", "").encode()).hexdigest()}
                       for hook in entry["hooks"]]} for entry in response["data"]]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cwd")
    options = parser.parse_args()
    try:
        print(json.dumps(inspect_hooks(options.cwd)))
    except Exception as error:
        raise SystemExit(str(error)) from error
