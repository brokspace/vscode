#!/usr/bin/env python3
# Brokspace for VS Code. SPDX-License-Identifier: MIT
"""
Renders the webview bundle (dist/) with a stand-in for the extension host. It
saves the pages into out/screenshots/pages (dark and light), and the states of
the chat into out/screenshots (dark, light and high contrast, at two widths).
Every rendered page is checked: a control without an accessible name fails the
run. `--check` renders and checks without saving the pages. The pictures in
docs/images are not made here: they are taken in a real editor.

Needs `npm run build` and Playwright (`pip install playwright && playwright
install chromium`). It shows the real React UI with sample data, not a running
editor. `BROWSER_CHANNEL=chrome` uses an installed Google Chrome instead of
Playwright's Chromium.
"""
import json
import os
import pathlib
import sys

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "out" / "screenshots" / "pages"
STATES_OUT = ROOT / "out" / "screenshots"
DOCUMENTED = ("dark", "light")
WIDTHS = (380, 260)
# Roles a person operates: each needs a name a screen reader can say.
OPERABLE = {"button", "link", "menu", "menuitem", "menuitemcheckbox", "menuitemradio", "listbox", "option", "tab",
            "switch", "checkbox", "radio", "textbox", "searchbox", "combobox", "slider", "spinbutton"}
UNNAMED = []
CHECK_ONLY = "--check" in sys.argv[1:]
DIST = ROOT / "dist"

THEMES = {
    "dark": dict(cls="vscode-dark", vars={
        "foreground": "#cccccc", "descriptionForeground": "#9d9d9d", "errorForeground": "#f85149",
        "focusBorder": "#007fd4", "editor-background": "#1e1e1e", "sideBar-background": "#252526",
        "editorWidget-background": "#252526", "panel-border": "#3c3c3c", "widget-border": "#454545",
        "input-background": "#3c3c3c", "input-foreground": "#cccccc", "input-border": "#3c3c3c",
        "button-background": "#0e639c", "button-foreground": "#ffffff", "button-hoverBackground": "#1177bb",
        "button-secondaryBackground": "#3a3d41", "button-secondaryForeground": "#ffffff",
        "list-hoverBackground": "#2a2d2e", "list-activeSelectionBackground": "#04395e", "list-activeSelectionForeground": "#ffffff", "textLink-foreground": "#3794ff", "textCodeBlock-background": "#2b2b2b",
        "toolbar-hoverBackground": "#5a5d5e50", "badge-background": "#4d4d4d", "badge-foreground": "#ffffff", "input-placeholderForeground": "#a6a6a6", "icon-foreground": "#c5c5c5", "testing-iconPassed": "#73c991",
    }),
    "light": dict(cls="vscode-light", vars={
        "foreground": "#3b3b3b", "descriptionForeground": "#717171", "errorForeground": "#a1260d",
        "focusBorder": "#005fb8", "editor-background": "#ffffff", "sideBar-background": "#f8f8f8",
        "editorWidget-background": "#f3f3f3", "panel-border": "#e5e5e5", "widget-border": "#c8c8c8",
        "input-background": "#ffffff", "input-foreground": "#3b3b3b", "input-border": "#cecece",
        "button-background": "#005fb8", "button-foreground": "#ffffff", "button-hoverBackground": "#0258a8",
        "button-secondaryBackground": "#e5e5e5", "button-secondaryForeground": "#3b3b3b",
        "list-hoverBackground": "#e8e8e8", "list-activeSelectionBackground": "#e4e6f1", "list-activeSelectionForeground": "#000000", "textLink-foreground": "#005fb8", "textCodeBlock-background": "#f0f0f0",
        "toolbar-hoverBackground": "#b8b8b850", "badge-background": "#c4c4c4", "badge-foreground": "#333333", "input-placeholderForeground": "#767676", "icon-foreground": "#3b3b3b", "testing-iconPassed": "#388a34",
    }),
}

THEMES["contrast"] = dict(cls="vscode-high-contrast", vars={
    **THEMES["dark"]["vars"], "foreground": "#ffffff", "descriptionForeground": "#ffffff", "focusBorder": "#f38518",
    "contrastBorder": "#6fc3df", "editor-background": "#000000", "sideBar-background": "#000000",
    "editorWidget-background": "#000000", "panel-border": "#6fc3df", "widget-border": "#6fc3df",
    "input-background": "#000000", "input-foreground": "#ffffff", "input-border": "#6fc3df",
    "button-background": "#000000", "button-foreground": "#ffffff", "list-hoverBackground": "#000000",
    "list-activeSelectionBackground": "#000000", "list-activeSelectionForeground": "#ffffff",
    "textCodeBlock-background": "#000000", "badge-background": "#000000", "icon-foreground": "#ffffff",
})

INFO = {"found": True, "path": "brok", "version": "0.6.0"}
STATUS = {"version": "0.6.0", "initialized": True, "llm": {"provider": "ollama", "model": "qwen2.5-coder:14b"},
          "memory": {"enabled": True, "sessions": True, "global": False, "counts": {"private": 3, "shared": 1, "global": 0}},
          "links": [], "shards": [], "daemon": {"running": True}}
READY = {"kind": "ready", "info": INFO, "status": STATUS}
FRESH = {"kind": "not-initialized", "info": INFO}

STEPS = [
    {"id": "1", "label": "Attached context", "kind": "read", "status": "done", "startedAt": 0, "endedAt": 4, "resources": ["src/auth/session.ts"]},
    {"id": "2", "label": "Searching the index", "kind": "read", "status": "done", "startedAt": 4, "endedAt": 160, "resources": []},
    {"id": "3", "label": "Asking your model", "kind": "network", "status": "done", "startedAt": 160, "endedAt": 2400, "resources": []},
]
TURN = {
    "id": "t1", "kind": "ask", "done": True, "question": "Where is authentication handled?",
    "answer": "Authentication is handled in **`src/auth/session.ts`**: `createSession` signs the token and `requireSession` verifies it on every request.\n\n- The middleware is registered in `src/server.ts`.\n- Tokens expire after 15 minutes (`SESSION_TTL`).",
    "sources": [{"path": "src/auth/session.ts", "start_line": 12, "end_line": 48, "symbol": "createSession"},
                {"path": "src/server.ts", "start_line": 30, "end_line": 41}],
    "model": "ollama/qwen2.5-coder:14b", "context": ["src/auth/session.ts"], "steps": STEPS,
}
CHIPS = [{"id": "c1", "kind": "file", "label": "src/auth/session.ts", "persistent": False, "chars": 3200,
          "truncated": False, "redactions": 0, "external": False, "omitted": False}]

# What the extension host answers to the History and Settings tabs.
DETAILED = {**READY, "status": {**STATUS, "root": "/home/dev/shop", "backends": ["lancedb"],
    "embeddings": {"enabled": True, "model": "nomic-embed-text-v1.5", "dimensions": 768},
    "index": [{"tier": "cold", "path": "", "files": 214, "chunks": 1630, "backend": "lancedb", "semantic": True}],
    "shards": [{"name": "brok-agent", "version": "0.5.3", "description": "Answers, reviews and change tracking", "state": "enabled"}]}}
ENTRY = lambda kind, text: {"kind": kind, "text": text}
COUNTS = lambda question=0, search=0, memory=0: {"question": question, "search": search, "memory": memory}
SESSIONS = {"enabled": True, "total": 3, "counts": COUNTS(3, 2, 1), "groups": [
    {"id": "s1", "title": "Where is authentication handled?", "updatedAt": 1795870800000, "counts": COUNTS(1, 1, 1), "more": 0,
     "entries": [ENTRY("question", "Where is authentication handled?"), ENTRY("search", "check_session"),
                 ENTRY("memory", "Sessions expire after one hour")]},
    {"id": "s2", "title": "How does the refresh flow work?", "updatedAt": 1795784400000, "counts": COUNTS(1, 1), "more": 0,
     "entries": [ENTRY("question", "How does the refresh flow work?"), ENTRY("search", "refresh token")]},
    {"id": "s3", "title": "Review the staged changes", "updatedAt": 1795698000000, "counts": COUNTS(1), "more": 0,
     "entries": [ENTRY("question", "/review staged")]}]}
LATENCY = lambda count, p50, p95: {"count": count, "p50_ms": p50, "p95_ms": p95}
METRICS = {"days": 7, "events": 96,
    "search": {"latency": LATENCY(64, 38, 120), "empty": 2, "semantic": 62, "with_links": 0, "with_memories": 5},
    "answers": {"latency": LATENCY(18, 4200, 9800), "first_token": LATENCY(18, 900, 1600), "failed": 0, "models": {}, "skills": {}},
    "index": {"latency": LATENCY(14, 210, 900), "files_indexed": 231, "last": None},
    "errors": {"count": 0, "commands": {}, "recent": []}}
CHECKS = [{"status": "ok", "name": "workspace", "detail": "/home/dev/shop"},
          {"status": "ok", "name": "index", "detail": "214 files, 1630 chunks"},
          {"status": "ok", "name": "agent", "detail": "brok-agent 0.5.3"},
          {"status": "warn", "name": "llm", "detail": "ollama is not reachable", "fix": "start Ollama, then check again"}]
PAGE = """<!doctype html><html lang="en"><head><meta charset="utf-8">
<link rel="stylesheet" href="file://%(dist)s/codicons/codicon.css"><link rel="stylesheet" href="file://%(dist)s/webview.css">
<style>:root{%(vars)s}</style></head><body class="%(cls)s"><div id="root"></div>
<script>window.__BROKSPACE__={page:'workspace',l10n:{},language:'en'};
window.__posted=[];window.acquireVsCodeApi=()=>({postMessage:m=>window.__posted.push(m),getState:()=>undefined,setState:()=>undefined});</script>
<script src="file://%(dist)s/webview.js"></script></body></html>"""


def send(page, *messages):
    for message in messages:
        page.evaluate("m => window.postMessage(m, '*')", message)
    page.wait_for_timeout(150)


CONFIG = {"llm": {"default": "ollama", "providers": {
    "ollama": {"base_url": "http://localhost:11434/v1", "model": "qwen2.5-coder:14b"},
    "lmstudio": {"base_url": "http://localhost:1234/v1", "model": "deepseek-coder-v2:16b"}}}}


def answer(page, **results):
    """Replies to every request the page has made for one of `results`."""
    page.wait_for_timeout(200)
    for call in page.evaluate("window.__posted"):
        if call.get("type") == "rpc" and call.get("method") in results:
            send(page, {"type": "rpc", "id": call["id"], "result": results[call["method"]]})


def open_history(page):
    page.get_by_role("tab", name="History").click()
    answer(page, sessions=SESSIONS)


def open_settings(page):
    page.get_by_role("tab", name="Settings").click()
    answer(page, config=CONFIG)


def open_diagnostics(page):
    page.get_by_role("tab", name="Diagnostics").click()
    answer(page, stats=METRICS, doctor=CHECKS)


def open_model_menu(page):
    page.click(".bk-pill")
    page.wait_for_timeout(100)
    call = [m for m in page.evaluate("window.__posted") if m.get("type") == "rpc" and m.get("method") == "config"][-1]
    send(page, {"type": "rpc", "id": call["id"], "result": CONFIG})


def unnamed_controls(page):
    """The controls of the page that have no accessible name, from Chrome's accessibility tree."""
    session = page.context.new_cdp_session(page)
    nodes = session.send("Accessibility.getFullAXTree")["nodes"]
    found = []
    for node in nodes:
        role = node.get("role", {}).get("value")
        # An icon font's glyph reaches the tree as a "name": only letters or digits say something.
        name = str(node.get("name", {}).get("value", ""))
        if not node.get("ignored") and role in OPERABLE and not any(c.isalnum() for c in name):
            element = session.send("DOM.describeNode", {"backendNodeId": node["backendDOMNodeId"]})["node"]
            attributes = dict(zip(element.get("attributes", [])[::2], element.get("attributes", [])[1::2]))
            found.append(f'{role} <{element["localName"]} class="{attributes.get("class", "")}" id="{attributes.get("id", "")}">')
    session.detach()
    return found


def shoot(browser, theme, width, name, state, messages, after=None, height=720, out=None):
    spec = THEMES[theme]
    css = ";".join(f"--vscode-{k}:{v}" for k, v in spec["vars"].items()) + ";--vscode-font-family:system-ui,sans-serif;--vscode-font-size:13px;--vscode-editor-font-family:monospace;--vscode-editor-font-size:12px"
    page = browser.new_page(viewport={"width": width, "height": height}, device_scale_factor=2)
    html = PAGE % {"dist": str(DIST), "vars": css, "cls": spec["cls"]}
    path = pathlib.Path("/tmp") / f"brokspace-shot-{theme}.html"
    path.write_text(html)
    page.goto(f"file://{path}")
    page.wait_for_selector(".bk-workspace")
    send(page, {"type": "state", "state": state, "root": "/home/dev/shop"},
         {"type": "editor/state", "file": "src/auth/session.ts", "selection": False, "sendWith": "enter"},
         *messages)
    if after:
        after(page)
        page.wait_for_timeout(150)
    UNNAMED.extend(f"{name}, {theme}, {width}px: {control}" for control in unnamed_controls(page))
    if out or not CHECK_ONLY:
        page.screenshot(path=str((out or OUT) / f"{name}-{theme}.png"))
    page.close()


def states(browser):
    """The states of the chat, in every theme and at both widths."""
    started = {"type": "onboarding/state", "mcpEnabled": True,
               "progress": {"version": 1, "acknowledged": True, "skipped": [], "firstAnswer": True, "dismissed": False}}
    empty = [started, {"type": "chat/state", "turns": []}]
    answered = [started, {"type": "chat/state", "turns": [TURN]}]
    chips = [*answered, {"type": "context/state", "items": [*CHIPS, {**CHIPS[0], "id": "c2", "kind": "selection",
             "label": "src/server.ts:30-41", "persistent": True, "redactions": 1}], "limit": 40000}]
    running = [started, {"type": "chat/state", "turns": [{**TURN, "done": False, "answer": "Authentication is", "sources": []}]}]
    failed = [started, {"type": "chat/state", "turns": [{**TURN, "answer": "", "sources": [],
              "error": "ollama is not reachable at http://localhost:11434/v1: start it, then retry"}]}]

    def typing(text):
        def after(page):
            page.click("textarea")
            page.keyboard.type(text)
        return after

    fallback = [started, {"type": "chat/state", "turns": [{**TURN, "fallbackFrom": "anthropic"}]}]
    scenes = (("fallback", fallback, None), ("idle", empty, None), ("plus-menu", empty, lambda page: page.click(".bk-context-button")),
              ("suggestions", empty, typing("/")), ("context-sources", empty, typing("@")),
              ("no-match", empty, typing("/nothing")), ("chips", chips, None), ("running", running, None),
              ("error", failed, None))
    for width in WIDTHS:
        out = STATES_OUT / str(width)
        out.mkdir(parents=True, exist_ok=True)
        for theme in THEMES:
            for name, messages, after in scenes:
                shoot(browser, theme, width, name, READY, messages, after=after, height=640, out=out)
            setting_up = [{**started, "progress": {**started["progress"], "firstAnswer": False}},
                          {"type": "onboarding/state", "mcpEnabled": True, "progress": {**started["progress"], "firstAnswer": False},
                           "task": {"title": "Setting up Brokspace", "text": "Indexed 1 284 files (9 912 chunks)", "step": 5, "total": 6,
                                    "cancellable": True}},
                          {"type": "chat/state", "turns": []}]
            shoot(browser, theme, width, "setting-up", FRESH, setting_up, height=640, out=out)


def main():
    if not (DIST / "webview.js").exists():
        sys.exit("run `npm run build` first")
    OUT.mkdir(parents=True, exist_ok=True)
    UNNAMED.clear()
    progress = {"version": 1, "acknowledged": False, "skipped": [], "firstAnswer": False, "dismissed": False}
    with sync_playwright() as p:
        browser = p.chromium.launch(channel=os.environ.get("BROWSER_CHANNEL") or None)
        for theme in DOCUMENTED:
            shoot(browser, theme, 380, "first-run", FRESH,
                  [{"type": "onboarding/state", "progress": {**progress, "acknowledged": True}, "mcpEnabled": True},
                   {"type": "chat/state", "turns": []}])
            shoot(browser, theme, 380, "conversation", READY,
                  [{"type": "onboarding/state", "progress": {**progress, "firstAnswer": True}, "mcpEnabled": True},
                   {"type": "chat/state", "turns": [TURN]}, {"type": "context/state", "items": CHIPS, "limit": 40000}])
            shoot(browser, theme, 380, "navigation", READY,
                  [{"type": "onboarding/state", "progress": {**progress, "firstAnswer": True}, "mcpEnabled": True},
                   {"type": "chat/state", "turns": [TURN]}],
                  after=lambda page: page.focus(".bk-chat-actions button"))
        ready_msgs = [{"type": "onboarding/state", "progress": {**progress, "firstAnswer": True}, "mcpEnabled": True},
                      {"type": "chat/state", "turns": [TURN]}, {"type": "context/state", "items": CHIPS, "limit": 40000}]
        for theme in DOCUMENTED:
            shoot(browser, theme, 380, "model-menu", READY, ready_msgs, after=open_model_menu)
            shoot(browser, theme, 380, "context-menu", READY, ready_msgs, after=lambda page: page.click(".bk-context-button"))
            no_llm = {**READY, "status": {**STATUS, "llm": {"provider": "none"}}}
            shoot(browser, theme, 380, "index-only", no_llm, ready_msgs)
            for name, after in (("history", open_history), ("settings", open_settings), ("diagnostics", open_diagnostics)):
                shoot(browser, theme, 380, name, DETAILED, ready_msgs, after=after)
        shoot(browser, "dark", 1000, "wide", READY, ready_msgs, height=760)
        shoot(browser, "dark", 260, "narrow", READY,
              [{"type": "onboarding/state", "progress": {**progress, "firstAnswer": True}, "mcpEnabled": True},
               {"type": "chat/state", "turns": [TURN]}], height=640)
        states(browser)
        browser.close()
    if UNNAMED:
        sys.exit("controls without an accessible name:\n  " + "\n  ".join(UNNAMED))
    print("every control has a name;", "checked" if CHECK_ONLY else f"saved to {OUT} and", STATES_OUT)


if __name__ == "__main__":
    main()
