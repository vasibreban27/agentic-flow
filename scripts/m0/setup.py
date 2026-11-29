#!/usr/bin/env python3
"""Explicit, user-local M0 installation. No auth, sudo, profiles or model calls."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import platform
import subprocess
import tarfile
import tempfile
import urllib.request


def download(url, target, expected_sha=None, max_bytes=450_000_000):
    if target.exists():
        raise RuntimeError(f"Refusing to overwrite download: {target}")
    digest = hashlib.sha256()
    size = 0
    with urllib.request.urlopen(url, timeout=45) as response, target.open("xb") as output:
        while chunk := response.read(1024 * 1024):
            size += len(chunk)
            if size > max_bytes:
                raise RuntimeError("Download exceeds size limit")
            digest.update(chunk)
            output.write(chunk)
    if expected_sha and digest.hexdigest() != expected_sha:
        raise RuntimeError("Download checksum mismatch")


def extract_node(archive, destination):
    # The signed/pinned distribution contains internal symlinks; data_filter
    # verifies their confinement as well as ordinary member paths.
    with tarfile.open(archive) as bundle:
        bundle.extractall(destination, filter="data")


def checked(args, env=None, cwd=None):
    subprocess.run(args, check=True, env=env, cwd=cwd, timeout=300)


def install(approved):
    if not approved:
        raise RuntimeError("Installation requires --approve-installation after user approval")
    if platform.system() != "Linux" or platform.machine() != "x86_64":
        raise RuntimeError("This pinned setup supports Linux x86-64 only")
    if os.geteuid() == 0:
        raise RuntimeError("Run user-local setup as your normal WSL user, not root")
    os.umask(0o077)
    plan = json.loads(Path(__file__).with_name("toolchain.json").read_text())
    base = Path.home() / ".local/share/agentic-flow/m0"
    destination = base / ("toolchain-" + "-".join(plan[key]["version"] for key in ("node", "claude", "codex")))
    if destination.exists() or destination.is_symlink():
        raise RuntimeError(f"Existing installation preserved: {destination}")
    base.mkdir(parents=True, exist_ok=True, mode=0o700)
    staging = Path(tempfile.mkdtemp(prefix="install-", dir=base))
    print(f"Preparing user-local installation: {staging}", flush=True)
    # Failed installations are retained for explicit inspection; never guess at cleanup.
    archive = staging / "node.tar.xz"
    download(plan["node"]["url"], archive, plan["node"]["sha256"], 100_000_000)
    extract_node(archive, staging)
    node_dir = staging / f"node-v{plan['node']['version']}-linux-x64"
    downloads = staging / "claude-release"
    downloads.mkdir()
    for name in ("manifest.json", "manifest.json.sig"):
        download(plan["claude"]["baseUrl"] + "/" + name, downloads / name, max_bytes=1_000_000)
    keyring = staging / "verification-keyring"
    keyring.mkdir(mode=0o700)
    key = downloads / "release-key.asc"
    download("https://downloads.claude.ai/keys/claude-code.asc", key, max_bytes=100_000)
    gpg = ["/usr/bin/gpg", "--batch", "--homedir", str(keyring)]
    checked(gpg + ["--import", str(key)])
    verification = subprocess.run(gpg + ["--status-fd=1", "--verify", str(downloads / "manifest.json.sig"), str(downloads / "manifest.json")],
                                  check=True, capture_output=True, text=True, timeout=30)
    fingerprint = plan["claude"]["signingFingerprint"]
    if not any(line.startswith("[GNUPG:] VALIDSIG ") and fingerprint in line.split() for line in verification.stdout.splitlines()):
        raise RuntimeError("Claude release signing fingerprint mismatch")
    manifest = json.loads((downloads / "manifest.json").read_text())
    if manifest["version"] != plan["claude"]["version"] or manifest["platforms"]["linux-x64"]["checksum"] != plan["claude"]["sha256"]:
        raise RuntimeError("Signed manifest differs from reviewed installation plan")
    binary_dir = staging / "bin"
    binary_dir.mkdir()
    claude = binary_dir / "claude"
    download(plan["claude"]["baseUrl"] + "/linux-x64/claude", claude, plan["claude"]["sha256"])
    claude.chmod(0o700)
    env = {"PATH": str(node_dir / "bin") + ":/usr/bin:/bin", "HOME": str(Path.home()), "LANG": "C.UTF-8",
           "NPM_CONFIG_USERCONFIG": str(staging / "empty-user.npmrc"), "NPM_CONFIG_GLOBALCONFIG": str(staging / "empty-global.npmrc"),
           "NPM_CONFIG_CACHE": str(staging / "npm-cache")}
    (staging / "empty-user.npmrc").touch()
    (staging / "empty-global.npmrc").touch()
    package_dir = staging / "codex-package"
    package_dir.mkdir()
    (package_dir / "package.json").write_text(json.dumps({
        "name": "agentic-flow-m0-toolchain", "private": True,
        "dependencies": {plan["codex"]["package"]: plan["codex"]["version"]},
    }) + "\n")
    checked([str(node_dir / "bin/node"), str(node_dir / "lib/node_modules/npm/bin/npm-cli.js"),
             "install", "--ignore-scripts", "--no-audit", "--no-fund", "--registry=https://registry.npmjs.org/"], env, package_dir)
    # Relative links survive the final rename. No shell profile or global bin is changed.
    (binary_dir / "node").symlink_to(Path("..") / node_dir.name / "bin/node")
    (binary_dir / "npm").symlink_to(Path("..") / node_dir.name / "bin/npm")
    (binary_dir / "codex").symlink_to(Path("../codex-package/node_modules/.bin/codex"))
    (staging / "installation.json").write_text(json.dumps(plan, indent=2) + "\n")
    staging.rename(destination)
    print(f"Installed: {destination}\nUse PATH={destination}/bin:/usr/bin:/bin", flush=True)
    # Kept locally: archives, signature, manifest and npm lockfile as setup evidence.


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--approve-installation", action="store_true")
    options = parser.parse_args()
    try:
        install(options.approve_installation)
    except Exception as error:
        raise SystemExit(str(error)) from error
