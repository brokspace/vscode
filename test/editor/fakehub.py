#!/usr/bin/env python3
# Brokspace for VS Code. SPDX-License-Identifier: MIT
"""A stand-in Shard Hub for the one-click install phase of drive.py (brokspace/vscode#222).

It serves what brok's `shard install` asks of a Hub, in Python, so that no real Hub is needed.

GET /api/v1/packages/<ns>/<name>/versions/<version>/install  -> the install answer (JSON)
GET /artifact/<ns>/<name>/<version>                          -> the .tar.gz of the version
POST /api/v1/packages/<ns>/<name>/versions/<version>/installs -> an install report: counted, with a voting receipt
PUT /api/v1/packages/<ns>/<name>/versions/<version>/vote      -> a vote with that receipt (brokspace/brok#600)

Packages (all in the namespace `acme`):
  demo-shard   1.0.0 allow
  warn-shard   1.0.0 warn (no analysis)
  deny-shard   1.0.0 deny
  wide-shard   1.0.0 reads src/;  1.1.0 reads src/ and secrets/, writes out/, network
  evil-shard   1.0.0 allow, a description with bidirectional and control characters
  quarantined-shard 1.0.0 the version is quarantined (the Hub says deny, reason `quarantined`);
  held-shard   1.0.0 the whole package is quarantined;
  blocked-shard 1.0.0 the version is blocked by the moderators (a plain refusal, not a quarantine)
"""
import gzip
import hashlib
import io
import json
import sys
import tarfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

TEXT = "Checks things ‮evil⁩ and\x07 more\nsecond line"


def manifest(name, version, read=("src/",), write=(), network=False, description="Checks things"):
    return {
        "name": name, "version": version, "entrypoint": "bin/demo", "description": description,
        "repository": f"https://github.com/acme/{name}",
        "permissions": {"filesystem": {"read": list(read), **({"write": list(write)} if write else {})},
                        **({"network": True} if network else {})},
        "subscribes_to": ["file:changed"], "publishes_to": ["demo:found"],
    }


PACKAGES = {
    "demo-shard": {"1.0.0": dict(decision="allow", manifest=manifest("demo-shard", "1.0.0"))},
    "warn-shard": {"1.0.0": dict(decision="warn", manifest=manifest("warn-shard", "1.0.0"))},
    "deny-shard": {"1.0.0": dict(decision="deny", manifest=manifest("deny-shard", "1.0.0"))},
    "wide-shard": {
        "1.0.0": dict(decision="allow", manifest=manifest("wide-shard", "1.0.0")),
        "1.1.0": dict(decision="allow", manifest=manifest("wide-shard", "1.1.0", read=("src/", "secrets/"), write=("out/",), network=True)),
    },
    "evil-shard": {"1.0.0": dict(decision="allow", manifest=manifest("evil-shard", "1.0.0", description=TEXT))},
    # What the Hub answers for quarantine (brok ADR 0042): `deny` with the one reason `quarantined`, and the moderation state.
    "quarantined-shard": {"1.0.0": dict(decision="deny", reason="quarantined", version_moderation="quarantined",
                                        manifest=manifest("quarantined-shard", "1.0.0"))},
    "held-shard": {"1.0.0": dict(decision="deny", reason="quarantined", package_moderation="quarantined",
                                 manifest=manifest("held-shard", "1.0.0"))},
    "blocked-shard": {"1.0.0": dict(decision="deny", reason="blocked", version_moderation="blocked",
                                    manifest=manifest("blocked-shard", "1.0.0"))},
}


def artifact(name, version):
    data = json.dumps(PACKAGES[name][version]["manifest"]).encode()
    builder = io.BytesIO()
    with tarfile.open(fileobj=builder, mode="w") as tar:
        for path, content in (("package/shard.json", data), ("package/bin/demo", b"#!/bin/sh\necho demo\n")):
            info = tarfile.TarInfo(path)
            info.size, info.mode, info.mtime = len(content), 0o755, 0
            tar.addfile(info, io.BytesIO(content))
    raw = io.BytesIO()
    with gzip.GzipFile(fileobj=raw, mode="wb", mtime=0) as gz:
        gz.write(builder.getvalue())
    return raw.getvalue()


def digest(name, version):
    return "sha256:" + hashlib.sha256(artifact(name, version)).hexdigest()


class Hub(BaseHTTPRequestHandler):
    requests = []
    origin = ""

    def log_message(self, *args):
        pass

    def reply(self, status, body, kind="application/json"):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(body)))
        self.send_header("connection", "close")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        Hub.requests.append(self.path)
        path = self.path.split("?")[0]
        parts = path.strip("/").split("/")
        if parts[:1] == ["artifact"] and len(parts) == 4:
            _, ns, name, version = parts
            if ns == "acme" and version in PACKAGES.get(name, {}):
                return self.reply(200, artifact(name, version), "application/gzip")
        if parts[:3] == ["api", "v1", "packages"] and len(parts) == 8 and parts[5] == "versions" and parts[7] == "install":
            ns, name, version = parts[3], parts[4], parts[6]
            info = PACKAGES.get(name, {}).get(version)
            if ns == "acme" and info:
                d = digest(name, version)
                deny = info["decision"] == "deny"
                return self.reply(200, {
                    "namespace": ns, "name": name, "version": version, "digest": d,
                    "commitSha": "0123456789abcdef0123456789abcdef01234567", "official": False,
                    "packageModeration": info.get("package_moderation", "active"),
                    "versionModeration": info.get("version_moderation", "active"),
                    "sources": [{"provider": "github_releases", "externalId": f"acme/{name}",
                                 "ref": f"{Hub.origin}/artifact/acme/{name}/{version}", "digest": d, "platform": None}],
                    "evidence": {"verdict": "passed", "analyzedDigest": d, "checkerVersion": "0.1.0", "rulesetVersion": "1.0.0",
                                 "signatureVerified": False, "provenanceVerified": False, "policyPassed": not deny},
                    "policy": {"ruleset": {"id": "hub-policy", "version": "1.0.0"}, "decision": info["decision"], "tier": "community",
                               "reasons": [] if info["decision"] == "allow" else
                               [{"code": info.get("reason") or ("no_analysis" if not deny else "blocked_rule"), "severity": info["decision"],
                                 "message": "No analysis." if not deny else "A rule of the Hub refuses this package."}]},
                    "installCommand": f"brok shard install {ns}/{name}",
                    "publisher": {"verified": ns == "acme", "trusted": False},
                })
        return self.reply(404, {"error": {"code": "not_found", "message": "no such version", "requestId": "r1"}})


    def body(self):
        length = int(self.headers.get("content-length") or 0)
        try:
            return json.loads(self.rfile.read(length) or b"{}")
        except ValueError:
            return {}

    def engagement(self, method):
        """The install report and the vote of Hub ADR 0025: one receipt per version, counts kept in memory."""
        Hub.requests.append(f"{method} {self.path}")
        parts = self.path.split("?")[0].strip("/").split("/")
        if parts[:3] != ["api", "v1", "packages"] or len(parts) != 8 or parts[5] != "versions":
            return self.reply(404, {"error": {"code": "not_found", "message": "no such route", "requestId": "r1"}})
        ns, name, version, what = parts[3], parts[4], parts[6], parts[7]
        if ns != "acme" or version not in PACKAGES.get(name, {}):
            return self.reply(404, {"error": {"code": "not_found", "message": "no such version", "requestId": "r1"}})
        key = f"{name}@{version}"
        stats = Hub.stats.setdefault(key, {"installs": 0, "upvotes": 0, "downvotes": 0})
        receipt = "bhr1." + hashlib.sha256(key.encode()).hexdigest()[:43]
        body = self.body()
        if method == "POST" and what == "installs":
            Hub.reports.append(body)
            stats["installs"] += 1
            return self.reply(200, {"counted": True, "receipt": receipt, "receiptExpiresAt": "2027-06-01T00:00:00Z", "stats": stats})
        if method == "PUT" and what == "vote":
            if body.get("receipt") != receipt or body.get("vote") not in ("up", "down", "none"):
                return self.reply(401, {"error": {"code": "unauthorized", "message": "bad receipt", "requestId": "r1"}})
            old, new = Hub.votes.get(key), body["vote"]
            for vote, field in (("up", "upvotes"), ("down", "downvotes")):
                stats[field] += (new == vote) - (old == vote)
            Hub.votes[key] = new
            return self.reply(200, {"vote": new, "stats": stats})
        return self.reply(404, {"error": {"code": "not_found", "message": "no such route", "requestId": "r1"}})

    def do_POST(self):
        self.engagement("POST")

    def do_PUT(self):
        self.engagement("PUT")


Hub.stats, Hub.votes, Hub.reports = {}, {}, []


def serve(port=0):
    server = ThreadingHTTPServer(("127.0.0.1", port), Hub)
    Hub.origin = f"http://127.0.0.1:{server.server_address[1]}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"{Hub.origin}/api/v1"


if __name__ == "__main__":
    server, url = serve(int(sys.argv[1]) if len(sys.argv) > 1 else 0)
    print(url, flush=True)
    for name, versions in PACKAGES.items():
        for version in versions:
            print(name, version, digest(name, version))
    threading.Event().wait()
