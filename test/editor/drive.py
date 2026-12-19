#!/usr/bin/env python3
# Brokspace for VS Code. SPDX-License-Identifier: MIT
"""
Drives the packaged extension in a real VS Code, for what unit and integration
tests cannot see: where the views are, shortcuts pressed inside a webview, the
Assistant header shortcuts (brokspace/vscode#158), layout at narrow widths (brokspace/vscode#134) and the level menu
(the full flow with a brok that has `brok level`, the older collaboration modes
with brok 0.21.0, and the upgrade hint with an older brok), and the Quick Skills
name in every place the editor shows it (brokspace/vscode#157), the
Assistant using the full width it is given (brokspace/vscode#160), the one
message box for searching and asking with its single History tab
(brokspace/vscode#161), Settings > AI Models with a stand-in agent CLI
(brokspace/vscode#150), the model of each shard with agent CLIs (brokspace/vscode#172), the Shard Hub tab with the shards installed here
and the online catalog marked as coming soon (brokspace/vscode#162), and Brok
Agents: the sidebar list, the editor page, the concurrency limit, pause,
resume and stop, and the settings (brokspace/vscode#151), and the Assistant that follows
them: the strip, `/agent` and `/agents`, the runs in the conversation and `@agents` (brokspace/vscode#164), and
Engineering Knowledge: evidence, decisions, the memory review and Context Packs with a brok that has them, and one
hint with an older one (brokspace/vscode#142), and `#`, which runs a Quick Skill of an installed shard on a model
picked for that run, and the results of a search listed from the best one, in a narrow side bar and a wide one.

    drive.py <.vsix> <VS Code folder> <brok> <brok-agent>

Needs Linux, a display (`xvfb-run -a`) and `pip install playwright`. The model
is a stand-in in this process: no key, and no model is downloaded. Buttons that
open external links are never pressed. On failure, screenshots and the editor's
log are left in out/editor. An editor that does not show its window is launched
again, with a new profile, up to `STARTS` times (only the start is repeated, never
a check). BROKSPACE_ONLY=unified (a name of `PHASES` in
`main`, comma separated) runs just those, to iterate on one change. BROKSPACE_ONLY=one_click drives installing from a
link of the Hub against a stand-in Hub (test/editor/fakehub.py); it needs a brok with `--consent-stdio` and says so when
it has none (a failure instead when BROKSPACE_REQUIRE_CONSENT_STDIO is set, as in CI).
"""
import contextlib
import json
import os
import pathlib
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import urllib.request
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import TimeoutError as PlaywrightTimeout
from playwright.sync_api import sync_playwright

import fakehub  # next to this file: the stand-in Hub of the one_click phase

VSIX, CODE, BROK, AGENT = (pathlib.Path(arg).resolve() for arg in sys.argv[1:5])
OUT = pathlib.Path(__file__).resolve().parents[2] / "out" / "editor"
# Screenshots go to out/editor, or to BROKSPACE_SHOTS when set.
SHOTS = pathlib.Path(os.environ.get("BROKSPACE_SHOTS") or OUT)
VERSION = json.loads((CODE / "resources/app/package.json").read_text())["version"]
# Compared as numbers: as text, "1.94.0" is after "1.106".
SECONDARY = tuple(int(part) for part in VERSION.split(".")[:2]) >= (1, 106)
SIDE_BAR = "workbench.parts.auxiliarybar" if SECONDARY else "workbench.parts.sidebar"
HIDE = "Control+Alt+b" if SECONDARY else "Control+b"
ANSWER = "Sessions are checked in `src/auth`."
QUESTION = "show me src/auth/a-very-long-file-name-for-the-session-validation-service.ts"
# The header of the Assistant, left to right (#158).
# A long answer with a code block and a wide table, for the layout (#160).
RICH = ("Sessions are checked in `src/auth`, " + "then refreshed and logged for every request; " * 6 + "\n\n"
        "```python\ndef check_session(request):  # " + "a long comment that does not fit a narrow side bar " * 3 + "\n    return True\n```\n\n"
        "| file | function | role | calls | notes |\n|---|---|---|---|---|\n"
        "| src/auth.py | check_session | validates the session cookie | 12 | " + "kept for compatibility " * 4 + "|\n")
answer = [ANSWER]
# Whether the stand-in model reports the tokens of an answer, as providers do at the end of a stream (#203).
report_usage = [False]
# Seconds the stand-in model takes to answer, so that agents can be seen running, queued and paused (#151).
delay = [0.0]
FAIL_ON = "FAIL-ON-PURPOSE"
# BROKSPACE_LOCALE=pt-br runs the editor in Brazilian Portuguese; only the `pt_br` and `shard_models` phases fit it
# (BROKSPACE_ONLY=pt_br,shard_models).
LOCALE = os.environ.get("BROKSPACE_LOCALE", "")
ACTIONS = ["Getting started", "Session history", "New session"]
# Every element of a webview that scrolls sideways.
OVERFLOW = """() => [...document.querySelectorAll('*')].filter((e) => {
    const x = getComputedStyle(e).overflowX;
    return e.clientWidth > 30 && e.scrollWidth > e.clientWidth + 1 && (x === 'auto' || x === 'scroll');
}).map((e) => `${e.className} ${e.scrollWidth}>${e.clientWidth}`)"""

# Launches of the editor before giving up on a window.
STARTS = 3

failures = []
# What the stand-in model was asked: the collaboration policy rides on the request.
requests = []


def check(name, ok, detail=""):
    print(f"{'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else f"  [{str(detail)[:300]}]"), flush=True)
    if not ok:
        failures.append(name)


def until(condition, seconds=30):
    """The first truthy value of `condition`, or its last value after the time."""
    deadline = time.time() + seconds
    while True:
        try:
            value = condition()
        except Exception:  # a frame being replaced while it is read
            value = None
        if value or time.time() > deadline:
            return value
        time.sleep(0.25)


class Model(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.reply(json.dumps({"data": [{"id": "qwen2.5-coder:7b"}]}), "application/json")

    def do_POST(self):
        requests.append(self.rfile.read(int(self.headers["content-length"])).decode("utf-8", "replace"))
        time.sleep(delay[0])
        if FAIL_ON in requests[-1]:
            self.reply(json.dumps({"error": {"message": "the model refused"}}), "application/json", 500)
            return
        chunk = json.dumps({"choices": [{"delta": {"content": answer[0]}}]})
        # The last chunk of a stream that asked for usage (`stream_options.include_usage`) carries the counts.
        last = ""
        if report_usage[0]:
            last = "data: " + json.dumps({"choices": [], "usage": {"prompt_tokens": 1200, "completion_tokens": 80}}) + "\n\n"
        self.reply(f"data: {chunk}\n\n{last}data: [DONE]\n\n", "text/event-stream")

    def reply(self, body, kind, status=200):
        data = body.encode()
        self.send_response(status)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def workspace(root, env, model_port):
    """A small repository set up with brok, answering through the stand-in."""
    ws = root / "ws"
    (ws / "src").mkdir(parents=True)
    (ws / "src/main.py").write_text("from auth import check_session\n")
    (ws / "src/auth.py").write_text("def check_session(request):\n    return True\n")
    # A shard manifest with a name the schema refuses (brokspace/vscode#152).
    (ws / "shard.json").write_text('{\n  "name": "Bad Name",\n  "version": "0.1.0"\n}\n')
    git = ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid"]
    for args in (["init", "-q"], ["add", "-A"], ["commit", "-qm", "init"]):
        subprocess.run(git + args, cwd=ws, env=env, check=True)
    subprocess.run(["brok", "init", "--yes", "--skip-model", "--no-llm", "--no-integrations"],
                   cwd=ws, env=env, check=True, capture_output=True)
    config = ws / ".brokspace/brok.yml"
    text = config.read_text()
    assert "http://localhost:11434/v1" in text, "the default provider moved"
    config.write_text(text.replace("http://localhost:11434/v1", f"http://127.0.0.1:{model_port}/v1"))
    subprocess.run(["brok", "start"], cwd=ws, env=env, check=True, capture_output=True)
    return ws


def workbench(browser, seconds=60):
    """The editor's window, or None after the time.

    The sync API of Playwright only hears of a new window inside a call to it: reading
    `pages` between `time.sleep` calls never sees a window that opened after the
    connection, which was the "no workbench" failure on VS Code 1.94.
    """
    context = browser.contexts[0]
    deadline = time.time() + seconds
    while True:
        page = next((p for p in context.pages if "workbench" in p.url), None)
        if page or time.time() > deadline:
            return page
        try:
            context.wait_for_event("page", timeout=250)
        except PlaywrightTimeout:
            pass


def tail(path, lines=40):
    try:
        text = path.read_text(errors="replace").splitlines()[-lines:]
    except OSError as error:
        return f"    (not read: {error})"
    return "\n".join(f"    {line}" for line in text) or "    (empty)"


def start_diagnostics(attempt, process, port, browser, user, log):
    """What is known about an editor that showed no window, printed and kept in out/editor."""
    code = process.poll()
    print(f"  the editor {'is still running' if code is None else f'exited with {code}'}", flush=True)
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as response:
            targets = [f"{target.get('type')} {target.get('url')}" for target in json.load(response)]
        print(f"  CDP targets: {targets}", flush=True)
    except (OSError, ValueError) as error:
        print(f"  CDP targets: not listed ({error})", flush=True)
    if browser:
        print(f"  pages Playwright knows: {[p.url for p in browser.contexts[0].pages]}", flush=True)
    print(f"  editor output:\n{tail(log)}", flush=True)
    for main_log in sorted(user.glob("logs/*/main.log")):
        print(f"  {main_log.name}:\n{tail(main_log)}", flush=True)
    shutil.copy(log, OUT / f"{VERSION}-start-{attempt}.log")
    if (user / "logs").is_dir():
        shutil.copytree(user / "logs", OUT / f"{VERSION}-start-{attempt}-logs", dirs_exist_ok=True,
                        ignore=shutil.ignore_patterns("*.sock"))


def kill_editor(process):
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait()


def start_editor(playwright, command, env, profile):
    """Launches the editor until its window shows: (process, browser, window, profile folder).

    Only this is repeated. `command(user, port)` is the command line, `profile(attempt)` a user data folder.
    """
    log = OUT / f"{VERSION}.log"
    for attempt in range(1, STARTS + 1):
        user = profile(attempt)
        port = free_port()
        with log.open("w") as output:
            process = subprocess.Popen(command(user, port), env=env, stdout=output, stderr=subprocess.STDOUT,
                                       start_new_session=True)
        browser = None
        try:
            # Stops waiting at once when the editor has exited.
            connected = until(lambda: process.poll() is not None
                              or playwright.chromium.connect_over_cdp(f"http://127.0.0.1:{port}"), 60)
            problem = "the editor did not start"
            if connected and process.poll() is None:
                browser, problem = connected, "no workbench"
                page = workbench(browser)
                if page:
                    return process, browser, page, user
        except Exception as error:  # a connection lost while the editor starts
            problem = str(error)
        except BaseException:
            kill_editor(process)
            raise
        # GitHub shows a warning on the run, so that a start that needed another try is not lost in a green job.
        prefix = "::warning::" if os.environ.get("GITHUB_ACTIONS") else ""
        print(f"{prefix}editor start {attempt} of {STARTS} failed: {problem}", flush=True)
        start_diagnostics(attempt, process, port, browser, user, log)
        if browser:
            try:
                browser.close()
            except Exception:
                pass
        kill_editor(process)
    sys.exit(f"the editor showed no window in {STARTS} tries")


class Editor:
    def __init__(self, page):
        self.page = page

    def command(self, name):
        picker = self.page.locator(".quick-input-widget")
        self.page.keyboard.press("F1")
        picker.wait_for(state="visible")
        self.page.keyboard.type(name)
        row = picker.locator(".monaco-list-row", has_text=name).first
        row.wait_for(state="visible")
        # The exact label when there is one: "Open the Assistant" must not pick
        # "Open the Assistant in the Editor", which recently used puts first.
        label = self.page.locator(".label-name").filter(has_text=re.compile(rf"^\s*{re.escape(name)}\s*$"))
        exact = picker.locator(".monaco-list-row", has=label)
        if exact.count():
            row = exact.first
        time.sleep(0.3)
        row.click()
        time.sleep(1)

    def frames(self):
        """The webviews holding a chat that can be seen."""
        found = []
        for frame in self.page.frames:
            try:
                box = frame.locator("textarea.bk-composer-input, .bk-composer textarea")
                if frame != self.page.main_frame and box.count() and box.first.is_visible():
                    found.append(frame)
            except Exception:
                pass
        return found

    def chat(self):
        """The webview of the side bar: the one with tabs, a visible one first (VS Code 1.94 keeps hidden copies)."""
        found = []
        for frame in self.page.frames:
            try:
                tabs = frame.locator(".bk-workspace-tab")
                if tabs.count():
                    if tabs.first.is_visible():
                        return frame
                    found.append(frame)
            except Exception:
                pass
        return found[0] if found else None

    def open_chat(self):
        self.command("Brokspace: Open the Assistant")
        frame = until(self.chat)
        assert frame, "the chat did not open"
        frame.locator(".bk-workspace-tab").nth(0).click()
        # A command may have left the box on Search or Ask (#161): the checks below ask questions as on Auto.
        auto = frame.get_by_role("radio", name="Auto", exact=True)
        if auto.count() and auto.first.get_attribute("aria-checked") != "true":
            auto.first.click()
        return frame

    def box(self):
        return self.chat().locator("textarea").first

    def text(self):
        return self.chat().locator("body").inner_text()

    def width(self, part):
        return self.page.evaluate(
            "(id) => { const e = document.getElementById(id); return e && e.offsetParent ? Math.round(e.getBoundingClientRect().width) : 0; }",
            part,
        )

    def resize(self, width):
        """Drags the sash of the side bar the chat is in."""
        left, right = self.page.evaluate(
            "(id) => { const r = document.getElementById(id).getBoundingClientRect(); return [r.left, r.right]; }", SIDE_BAR
        )
        edge, goal = (left, right - width) if SECONDARY else (right, left + width)
        sashes = self.page.evaluate(
            """() => [...document.querySelectorAll('.monaco-sash.vertical:not(.disabled)')]
                .map((e) => e.getBoundingClientRect()).filter((r) => r.height > 300).map((r) => r.x + r.width / 2)"""
        )
        x = min(sashes, key=lambda value: abs(value - edge))
        self.page.mouse.move(x, 300)
        time.sleep(0.5)
        self.page.mouse.down()
        self.page.mouse.move(goal, 300, steps=12)
        self.page.mouse.up()
        time.sleep(1)

    def action(self, name):
        """A button of the Assistant header."""
        return self.chat().locator(".bk-chat-head").get_by_role("button", name=name, exact=True)

    def settings(self, section):
        """A section of the Settings tab of the side bar."""
        frame = self.open_chat()
        frame.locator("#bk-tab-settings").click()
        frame.locator(".bk-settings-nav").get_by_role("button", name=section, exact=True).click()
        return frame

    def view(self, name):
        """A Brokspace view, from the command palette."""
        self.command(f"Brokspace: Focus on {name} View")

    def editor_tabs(self):
        return self.page.locator(".tabs-container .tab .label-name").all_inner_texts()


def release_webview_focus(page):
    """Gives the keyboard back to the workbench. After a click inside a webview the focus stays in its frame, and
    keys typed for the workbench (Control+p and a file name) can land in the page instead of in Quick Open."""
    page.evaluate("() => { const e = document.activeElement; if (e && e.tagName === 'IFRAME') e.blur(); }")


def shot(page, name):
    """A screenshot in out/editor, to look at after a run."""
    page.screenshot(path=str(SHOTS / f"{VERSION}-{name}.png"))


def editor_button(editor):
    """The Brokspace button on an editor opens the side bar it is in, even when that bar is hidden."""
    page = editor.page
    here = SIDE_BAR
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    button = page.locator('.editor-actions .action-label[aria-label^="Open Brokspace"]')
    check("an editor has the Brokspace button", until(lambda: button.count() and button.first.is_visible(), 15))
    if editor.width(here):
        page.keyboard.press(HIDE)
        until(lambda: editor.width(here) == 0, 10)
    shot(page, "editor-button")
    button.first.click()
    check("the Brokspace button opens the side bar with the chat",
          until(lambda: editor.width(here) > 0 and editor.chat() is not None, 15), editor.width(here))
    shot(page, "editor-button-opened")


def shard_schema(editor):
    """shard.json is checked against the bundled shard manifest schema (brokspace/vscode#152)."""
    page = editor.page
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("shard.json")
    time.sleep(1)
    page.keyboard.press("Enter")
    squiggle = page.locator(".monaco-editor .squiggly-warning, .monaco-editor .squiggly-error")
    check("a wrong shard.json name is underlined", until(lambda: squiggle.count(), 20))
    page.keyboard.press("Control+Shift+m")
    problems = page.locator(".markers-panel")
    check("the problem names the schema pattern",
          until(lambda: problems.count() and "pattern" in problems.first.inner_text(), 15),
          problems.first.inner_text() if problems.count() else "")
    shot(page, "shard-schema")
    page.keyboard.press("Control+Shift+m")
    page.keyboard.press("Control+w")


def brok_yml(editor, ws):
    """brok.yml: completions for what its schema cannot list, and warnings for provider references brok
    refuses (brokspace/vscode#152). Nothing is saved. The schema itself (`yamlValidation`) takes a YAML
    extension, which this run does not install.
    """
    page = editor.page
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()
    lines = original.splitlines()
    default = next(i for i, line in enumerate(lines) if re.match(r"  default: ", line)) + 1
    model = next(i for i, line in enumerate(lines) if "model: qwen2.5-coder:7b" in line) + 1
    editor.command("File: Open File...")
    box = page.locator(".quick-input-widget .quick-input-box input").first
    box.wait_for(state="visible")
    time.sleep(1)
    box.fill(str(config))
    time.sleep(1)
    box.press("Enter")
    check("brok.yml opens", until(lambda: "brok.yml" in editor.editor_tabs(), 20), editor.editor_tabs())
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    rows = page.locator(".suggest-widget.visible .monaco-list-row")
    offered = lambda: [row.locator(".label-name").first.inner_text() for row in rows.all()]  # noqa: E731

    def end_of(line):
        page.keyboard.press("Escape")
        page.keyboard.press("Control+g")
        page.keyboard.type(f"{line}:999")
        page.keyboard.press("Enter")
        time.sleep(0.5)

    def erase(count):
        for _ in range(count):
            page.keyboard.press("Backspace")

    def suggest(expected):
        page.keyboard.press("Escape")
        page.keyboard.press("Control+Space")
        until(lambda: expected in offered(), 20)
        return offered()

    def problems():
        page.keyboard.press("Escape")
        page.keyboard.press("Control+Shift+m")
        panel = page.locator(".markers-panel")
        until(lambda: panel.count() and panel.first.is_visible(), 10)
        time.sleep(1)
        text = panel.first.inner_text().replace("\xa0", " ")
        shot(page, "brok-yml-problems")
        page.keyboard.press("Control+Shift+m")
        page.locator(".editor-instance .monaco-editor .view-lines").first.click()
        return text

    end_of(default)
    erase(len("ollama"))
    names = suggest("lmstudio")
    check("llm.default offers the providers of the file", {"ollama", "lmstudio", "anthropic", "deepseek"} <= set(names), names)
    shot(page, "brok-yml-default")
    page.keyboard.press("Escape")
    page.keyboard.type("nope")
    squiggle = page.locator(".editor-instance .monaco-editor .squiggly-warning")
    check("a provider that does not exist is underlined", until(lambda: squiggle.count(), 15))
    text = problems()
    check("and the problem says so", 'llm.default names "nope"' in text, text[:400])
    end_of(default)
    erase(len("nope"))
    page.keyboard.type("ollama")
    check("the warning goes with the fix", until(lambda: not squiggle.count(), 15), squiggle.count())

    page.keyboard.press("Escape")
    page.keyboard.press("Enter")
    page.keyboard.type("fallback: ")
    names = suggest("lmstudio")
    check("llm.fallback offers only providers on this machine", sorted(names) == ["lmstudio", "ollama"], names)
    shot(page, "brok-yml-fallback")
    page.keyboard.press("Escape")
    page.keyboard.type("lmst")
    names = suggest("lmstudio")
    page.keyboard.press("Enter")
    check("a suggestion is inserted",
          until(lambda: "fallback: lmstudio" in page.locator(".editor-instance .view-lines").first.inner_text().replace("\xa0", " "), 10))

    # The line added above moved the model down by one.
    end_of(model + 1)
    erase(len("qwen2.5-coder:7b"))
    listed = subprocess.run([str(ws.parent / "bin" / "brok"), "llm", "models", "--provider=ollama", "--json"], cwd=ws,
                            capture_output=True).returncode == 0
    if listed:
        names = suggest("qwen2.5-coder:7b")
        check("a model on this machine is offered from what brok lists", "qwen2.5-coder:7b" in names, names)
        shot(page, "brok-yml-model")
    page.keyboard.press("Escape")
    page.keyboard.type("qwen2.5-coder:7b")
    page.keyboard.press("Escape")
    page.keyboard.press("Enter")
    page.keyboard.type("kind: ")
    names = suggest("openai")
    check("a fixed value of the schema is offered, once", names.count("openai") == 1 and names.count("cli") == 1, names)
    shot(page, "brok-yml-kind")
    page.keyboard.press("Escape")
    page.keyboard.type("openai")

    page.keyboard.press("Escape")
    editor.command("File: Revert File")
    time.sleep(1)
    page.keyboard.press("Control+w")
    check("brok.yml was not saved", config.read_text() == original)


def pr_review(editor, ws, env):
    """`/pr`: the pull request of the branch, its findings in the editor and step by step in the Assistant (#248).

    `origin` is a bare repository next to the workspace and `gh` a stand-in that knows pull request 7 and
    logs what it is asked to post: nothing reaches GitHub.
    """
    page = editor.page
    root = ws.parent
    git = ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid"]
    subprocess.run(["git", "init", "-q", "--bare", str(root / "origin.git")], check=True)
    subprocess.run(git + ["remote", "add", "origin", str(root / "origin.git")], cwd=ws, env=env, check=True)
    subprocess.run(git + ["push", "-q", "origin", "HEAD:refs/heads/staging"], cwd=ws, env=env, check=True)
    subprocess.run(git + ["switch", "-q", "-c", "fix/sessions"], cwd=ws, env=env, check=True)
    (ws / "src/auth.py").write_text("def check_session(request):\n    if not request:\n        return False\n    return True\n")
    (ws / "src/keys.py").write_text('API = "x"\naws_secret_access_key = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY"\n')
    subprocess.run(git + ["add", "src"], cwd=ws, env=env, check=True)
    subprocess.run(git + ["commit", "-qm", "check sessions"], cwd=ws, env=env, check=True)
    head = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ws, env=env, capture_output=True, text=True).stdout.strip()
    log = root / "gh.log"
    pr = json.dumps({"number": 7, "title": "Check sessions", "url": "https://github.com/acme/app/pull/7",
                     "baseRefName": "staging", "headRefName": "fix/sessions", "headRefOid": head, "state": "OPEN"})
    (root / "bin/gh").write_text(
        f"#!/bin/sh\necho \"$@\" >> '{log}'\n"
        f"[ \"$1\" = pr ] && [ \"$2\" = view ] && {{ cat <<'EOF'\n{pr}\nEOF\nexit 0; }}\nexit 0\n")
    (root / "bin/gh").chmod(0o755)

    editor.open_chat()
    frame = editor.chat()
    turn = say(editor, "/pr")
    review = turn.locator(".bk-review")
    check("/pr reviews the pull request of the branch", until(lambda: review.count(), 60), turn.inner_text()[-400:])
    check("the summary names the pull request", "#7 Check sessions" in review.inner_text(), review.inner_text()[:300])
    check("a finding is in focus", until(lambda: review.locator(".bk-review-current").count(), 10))
    shot(page, "pr-review-summary")

    # The first finding opened in the editor, highlighted, with a hover that offers the diff.
    check("the first finding opens in the editor", until(lambda: page.locator(".tab.active", has_text="auth.py").count(), 15))
    check("the finding is highlighted in the editor",
          until(lambda: page.locator(".editor-instance .monaco-editor .view-overlays div[class*='ced-']").count(), 10))
    editor.command("View: Focus Active Editor Group")
    page.keyboard.press("Control+k")
    page.keyboard.press("Control+i")
    hover = page.locator(".monaco-hover:visible")
    check("the hover of a finding offers Compare with diff", until(lambda: hover.count()
          and "Compare with diff" in hover.first.inner_text(), 10), hover.first.inner_text() if hover.count() else "")
    shot(page, "pr-review-hover")
    page.keyboard.press("Escape")

    review.get_by_role("button", name="Compare with Diff").click()
    check("Compare with Diff opens a diff", until(lambda: page.locator(".monaco-diff-editor").count(), 15))
    shot(page, "pr-review-diff")

    where = ".bk-review-current .bk-muted code"
    before = review.locator(where).first.inner_text()
    review.get_by_role("button", name="Dismiss").click()
    check("Dismiss moves to the next finding", until(
        lambda: review.locator(where).first.inner_text() != before
        or not review.locator(".bk-review-current").count(), 10))
    check("the progress counts the dismissed finding", until(lambda: "1 of" in review.inner_text(), 5), review.inner_text()[:300])

    if review.get_by_role("button", name="Comment on PR").count():
        review.get_by_role("button", name="Comment on PR").click()
        dialog = page.locator(".monaco-dialog-box")
        check("posting asks first", until(lambda: dialog.count(), 10))
        shot(page, "pr-review-post")
        dialog.get_by_role("button", name="Post Comment").click()
        check("the comment goes to gh, on the head commit", until(
            lambda: log.exists() and any(line.startswith(("api ", "pr comment")) for line in log.read_text().splitlines()), 10),
            log.read_text() if log.exists() else "")
    else:
        check("gh signed in lets the review comment", False, review.inner_text()[:300])
    shot(page, "pr-review-after")
    editor.command("Brokspace: Clear Review Findings")
    page.keyboard.press("Control+k")
    page.keyboard.press("w")
    # The phases after this one see the workspace as it was.
    subprocess.run(["git", "switch", "-q", "-"], cwd=ws, env=env, check=True)


def whats_new(editor):
    """What's New previews the changelog that vsce stores as changelog.md (#246)."""
    page = editor.page
    editor.command("Brokspace: What's New")
    preview = lambda: [f for f in page.frames if f.locator("h1", has_text="Changelog").count()]
    check("What's New shows the changelog", until(lambda: bool(preview()), 20),
          page.locator(".tab.active").first.inner_text() if page.locator(".tab.active").count() else "")
    shot(page, "whats-new")
    # Control+w pressed inside the preview's webview closed it but left the keyboard focus in the removed frame:
    # the next F1 reached nothing and the next phase timed out on the command palette. The tab is closed with its
    # own button, and the focus given back to the workbench once it is gone.
    tab = page.locator(".tab.active").first
    tab.hover()
    tab.locator(".tab-actions .action-label").first.click()
    check("What's New closes", until(lambda: not preview(), 10))
    page.locator(".part.editor").first.click(position={"x": 40, "y": 10})


def checks(editor):
    page = editor.page
    shard_schema(editor)
    editor_button(editor)
    # Before the side bar view was ever resolved: the reveal must wait for the page to load (#169 review).
    cold = editor.chat() is None
    editor.command("Brokspace: Show Session History")
    check(f"Show Session History opens History{' before the view existed' if cold else ''}",
          until(lambda: editor.chat() is not None
                and editor.chat().locator("#bk-tab-history").get_attribute("aria-selected") == "true", 20))
    shot(page, "history-first")
    editor.open_chat()
    editor.open_chat()
    check("Open Chat twice shows one chat", len(editor.frames()) == 1, len(editor.frames()))
    here, there = ("workbench.parts.auxiliarybar", "workbench.parts.sidebar")[:: 1 if SECONDARY else -1]
    labels = page.locator(".part.activitybar .action-label").evaluate_all("(all) => all.map((e) => e.ariaLabel)")
    check("the chat is in the side bar of this version", editor.width(here) > 0 and editor.chat() is not None, here)
    check("the Activity Bar icon is only for editors without a Secondary Side Bar",
          any((label or "").startswith("Brokspace") for label in labels) != SECONDARY, labels)

    editor.box().fill(QUESTION)
    editor.box().press("Enter")
    check("a question is answered", until(lambda: "Sessions are checked" in editor.text()), editor.text()[-200:])

    editor.box().click()
    editor.box().fill("my unsent draft")
    page.keyboard.press(HIDE)
    check("the side bar hides", until(lambda: editor.width(here) == 0, 10), (editor.width(here), editor.width(there)))
    editor.command("Brokspace: Open the Assistant")
    check("Open Chat reveals it again", until(lambda: editor.width(here) > 0, 10))
    check("the draft and the conversation are kept",
          editor.box().input_value() == "my unsent draft" and "Sessions are checked" in editor.text(),
          editor.box().input_value())
    editor.box().fill("")

    editor.box().click()
    time.sleep(1)
    page.keyboard.press("Control+Alt+n")
    check("Ctrl+Alt+N inside the chat starts a new one",
          until(lambda: "Sessions are checked" not in editor.text(), 10), editor.text()[-200:])

    # One conversation with a long question, for the widths: in History too.
    editor.box().fill(QUESTION)
    editor.box().press("Enter")
    until(lambda: "Sessions are checked" in editor.text())
    for target in (170, 235, 300, 520):
        editor.resize(target)
        frame = editor.chat()
        got = frame.evaluate("innerWidth")
        check(f"the side bar takes about {target}px", abs(got - target) < 40, got)
        for tab in ("chat", "history", "hub", "settings"):
            frame.locator(f"#bk-tab-{tab}").click()
            time.sleep(1)
            over = frame.evaluate(OVERFLOW)
            check(f"nothing scrolls sideways in {tab} at {got}px", not over, over)
        frame.locator(".bk-workspace-tab").nth(0).click()
    editor.resize(320)

    header(editor)


def header(editor):
    """The Assistant: its name, its icon and three header shortcuts in place of the Tools menu (#158)."""
    page = editor.page
    frame = editor.open_chat()
    tab = frame.locator("#bk-tab-chat")
    check("the first tab is called Assistant", tab.inner_text().strip() == "Assistant", tab.inner_text())
    check("the Assistant tab has its own icon", tab.locator("svg.bk-assistant-icon").count() == 1)
    pane = page.locator(".pane-header:visible, .composite.title:visible", has_text=re.compile("Assistant", re.I))
    check("the view is called Assistant in the editor", until(lambda: pane.count(), 10))
    check("the Tools menu is gone", frame.locator(".bk-tools").count() == 0)
    head = frame.locator(".bk-chat-head")
    labels = head.get_by_role("button").evaluate_all("(all) => all.map((e) => e.getAttribute('aria-label'))")
    check("the header has the three shortcuts in order", labels == ACTIONS, labels)
    titles = head.get_by_role("button").evaluate_all("(all) => all.map((e) => e.title)")
    check("each shortcut has a tooltip", titles == ACTIONS, titles)

    # Keyboard: Tab walks the shortcuts, Enter presses one.
    editor.action("Getting started").focus()
    page.keyboard.press("Tab")
    focused = frame.evaluate("document.activeElement.getAttribute('aria-label')")
    check("Tab goes from Getting started to Session history", focused == "Session history", focused)
    page.keyboard.press("Enter")
    check("Session history shows the History tab",
          until(lambda: frame.locator("#bk-tab-history").get_attribute("aria-selected") == "true", 10))
    shot(page, "assistant-history")
    frame.locator("#bk-tab-chat").click()
    editor.action("New session").focus()
    page.keyboard.press("Enter")
    check("New session starts an empty conversation",
          until(lambda: "Sessions are checked" not in editor.text(), 10), editor.text()[-200:])
    editor.action("Getting started").click()
    check("Getting started shows the checklist",
          until(lambda: editor.chat().get_by_text("Getting started", exact=True).is_visible(), 10))

    # What the Tools menu held stays reachable from the palette and Settings.
    editor.command("Brokspace: Search the Workspace")
    check("Search the Workspace is in the palette and opens the Assistant on Search",
          until(lambda: editor.chat() is not None and route(editor.chat()) == "Search", 10), route(editor.chat()))
    check("it opens no picker of its own", not page.locator(".quick-input-widget").is_visible())
    for section, words in (("Memory", "What Brokspace remembers"),
                           ("Linked workspaces", "Other workspaces this one depends on"),
                           ("Coding agents", "MCP server in this editor")):
        editor.settings(section)
        check(f"Settings > {section} opens", until(lambda: words in editor.text(), 10), editor.text()[:200])
    for name in ("Quick Skills", "Brok Agents", "Linked Workspaces"):
        editor.view(name)
        pane = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=name)
        check(f"{name} opens from the palette", until(lambda: pane.count(), 10))
    editor.command("Brokspace: Doctor")
    output = page.locator(".part.panel .view-lines")
    check("Doctor shows the report", until(lambda: "source control" in output.inner_text().replace("\xa0", " "), 30))
    editor.command("Brokspace: Show Session History")
    check("Show Session History opens the History tab",
          until(lambda: editor.chat().locator("#bk-tab-history").get_attribute("aria-selected") == "true", 10))
    editor.chat().locator("#bk-tab-chat").click()
    editor.command("Brokspace: Open the Assistant in the Editor")
    check("Open the Assistant in the Editor opens a tab",
          until(lambda: any("Brokspace" in tab for tab in editor.editor_tabs()), 15), editor.editor_tabs())
    check("the chat of the editor tab loads too", until(lambda: len(editor.frames()) == 2, 20), len(editor.frames()))
    panel = next((f for f in editor.frames() if not f.locator(".bk-workspace-tab").count()), None)
    if panel:
        labels = panel.locator(".bk-chat-head").get_by_role("button").evaluate_all(
            "(all) => all.map((e) => e.getAttribute('aria-label'))")
        check("the editor tab has the same shortcuts", labels == ACTIONS, labels)
        # Focus then Enter: VS Code 1.94 spends the first click on an unfocused editor webview.
        panel.locator(".bk-chat-head").get_by_role("button", name="Session history").focus()
        page.keyboard.press("Enter")
        check("its Session history opens the side bar on History",
              until(lambda: editor.chat().locator("#bk-tab-history").get_attribute("aria-selected") == "true", 10),
              editor.width(SIDE_BAR))
    tab = page.locator(".tabs-container .tab", has_text="Brokspace Assistant")
    if tab.count():
        tab.first.hover()
        tab.first.locator(".tab-actions .action-label").first.click()
    check("the editor tab closes", until(lambda: not tab.count(), 10))
    editor.open_chat()


def sidebar(editor):
    """No Overview or Memory views; Link a Workspace opens its form; Diagnostics is a tab with the bug report (#159)."""
    page = editor.page
    # Keys go to the workbench, not to a field of the settings page left focused.
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    frame = editor.open_chat()
    headers = page.locator(".pane-header:visible").all_inner_texts()
    check("the Overview and Memory views are gone",
          not any(re.search(r"\b(Overview|Memory)\b", h, re.I) for h in headers), headers)
    tabs = frame.locator(".bk-workspace-tab").all_inner_texts()
    check("Diagnostics is a tab next to Settings", [t.strip() for t in tabs][3:] == ["Settings", "Diagnostics"], tabs)
    nav = frame.locator("#bk-panel-settings .bk-settings-nav").inner_text()
    check("Settings lists neither Diagnostics nor Report a bug", "Diagnostics" not in nav and "Report" not in nav, nav)
    mounted = frame.locator("#bk-panel-diagnostics .bk-settings").count()
    print(f"  Diagnostics mounted before it was opened: {bool(mounted)}", flush=True)
    editor.command("Brokspace: Diagnostics")
    selected = lambda id: frame.locator(f"#bk-tab-{id}").get_attribute("aria-selected") == "true"  # noqa: E731
    check("Brokspace: Diagnostics opens the Diagnostics tab", until(lambda: selected("diagnostics"), 10))
    report = frame.locator("#bk-panel-diagnostics #bk-report")
    check("the bug report is inside Diagnostics", until(lambda: report.is_visible(), 10))
    editor.command("Brokspace: Report a Bug")
    focused = lambda: frame.evaluate("document.activeElement && document.activeElement.dataset.reveal")  # noqa: E731
    check("Report a Bug opens Diagnostics on the form", until(lambda: selected("diagnostics") and focused() == "report-title", 10),
          focused())
    editor.command("Brokspace: Link a Workspace")
    form = frame.locator("#bk-panel-settings #bk-link-form")
    check("Link a Workspace opens the form in Linked workspaces",
          until(lambda: selected("settings") and form.is_visible() and focused() == "link-target", 10), focused())
    frame.locator("#bk-panel-settings").get_by_role("button", name="Cancel").click()
    check("no Link a Workspace editor tab opened", not any("Settings" in tab for tab in editor.editor_tabs()), editor.editor_tabs())


def sidebar_looks(editor, user):
    """Screenshots of Settings > Overview and Diagnostics: narrow and wide, dark and light (#159)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "light" if "Light" in theme else "dark"
        for width in (170, 520):
            editor.resize(width)
            frame = editor.settings("Overview")
            time.sleep(1)
            shot(page, f"sidebar-overview-{tone}-{width}")
            over = frame.evaluate(OVERFLOW)
            check(f"Settings scrolls no sideways at {width}px ({theme})", not over, over)
            cut = frame.locator("#bk-panel-settings [aria-label=\"Everyday actions\"] button").evaluate_all(
                "(all) => all.filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.innerText)")
            check(f"the everyday actions fit at {width}px ({theme})", not cut, cut)
            frame.locator("#bk-panel-settings [aria-label=\"Everyday actions\"]").scroll_into_view_if_needed()
            time.sleep(0.3)
            shot(page, f"sidebar-actions-{tone}-{width}")
            frame.locator("#bk-tab-diagnostics").click()
            time.sleep(2)
            shot(page, f"sidebar-diagnostics-{tone}-{width}")
            frame.locator("#bk-panel-diagnostics #bk-report").scroll_into_view_if_needed()
            time.sleep(0.5)
            shot(page, f"sidebar-report-{tone}-{width}")
            over = frame.evaluate(OVERFLOW)
            wide = frame.evaluate("""() => { const p = document.getElementById('bk-panel-diagnostics');
                const edge = p.getBoundingClientRect().left + p.clientWidth;
                return [...p.querySelectorAll('*')]
                .filter((e) => e.getBoundingClientRect().right > edge + 1 || (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX === "visible"))
                .slice(-4).map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().width)}`); }""")
            check(f"Diagnostics scrolls no sideways at {width}px ({theme})", not over, [over, wide])
            clipped = frame.locator(".bk-workspace-tab").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth; }).length")
            check(f"no side bar tab is clipped at {width}px ({theme})", clipped == 0, clipped)
    settings.write_text(json.dumps(base))
    editor.resize(320)


def header_looks(editor, user):
    """Screenshots of the header: narrow and wide, dark and light (#158)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        for width in (170, 520):
            editor.resize(width)
            frame = editor.open_chat()
            time.sleep(1)
            shot(page, f"assistant-{'light' if 'Light' in theme else 'dark'}-{width}")
            clipped = frame.locator(".bk-chat-head").get_by_role("button").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth; }).length")
            check(f"no header shortcut is clipped at {width}px ({theme})", clipped == 0, clipped)
            over = frame.evaluate(OVERFLOW)
            check(f"nothing scrolls sideways at {width}px ({theme})", not over, over)
    settings.write_text(json.dumps(base))
    editor.resize(320)


# What scrolls sideways other than code blocks and tables, and what sticks out of the webview.
SPILL = """() => {
    const own = (e) => e.closest('pre, table');
    const scroll = [...document.querySelectorAll('*')].filter((e) => {
        const x = getComputedStyle(e).overflowX;
        return !own(e) && e.clientWidth > 30 && e.scrollWidth > e.clientWidth + 1 && (x === 'auto' || x === 'scroll');
    });
    const out = [...document.querySelectorAll('.bk-chat-head *, .bk-composer *, .bk-chat-log > *')].filter((e) => {
        const r = e.getBoundingClientRect();
        return !own(e) && r.width > 0 && (r.right > innerWidth + 1 || r.left < -1);
    });
    return [...scroll, ...out].slice(0, 6).map((e) => `${e.tagName}.${e.className}`);
}"""
# How the conversation uses the width: the log and the composer against the webview, and what scrolls inside itself.
FILL = """() => {
    const log = document.querySelector('.bk-chat-log'), box = document.querySelector('.bk-composer');
    const pre = document.querySelector('.bk-markdown pre'), table = document.querySelector('.bk-markdown table');
    return { view: innerWidth, log: Math.round(log.getBoundingClientRect().width), box: Math.round(box.getBoundingClientRect().width),
             pre: pre ? getComputedStyle(pre).overflowX === 'auto' && pre.getBoundingClientRect().right <= innerWidth + 1 : null,
             table: table ? getComputedStyle(table).overflowX : null };
}"""


def assistant_layout(editor, user):
    """The Assistant uses the width it is given, from a narrow side bar to an editor tab (#160)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    answer[0] = RICH
    frame = editor.open_chat()
    editor.action("New session").click()
    editor.box().fill("how are sessions checked?")
    editor.box().press("Enter")
    check("the long answer arrives", until(lambda: frame.locator(".bk-markdown table").count(), 30), editor.text()[-300:])

    def measure(frame, where):
        fill = frame.evaluate(FILL)
        check(f"the conversation fills the width {where}", fill["log"] >= fill["view"] - 2 and fill["box"] >= fill["view"] * 0.8, fill)
        check(f"code blocks and tables scroll inside themselves {where}", fill["pre"] and fill["table"] == "auto", fill)
        spill = frame.evaluate(SPILL)
        check(f"nothing else scrolls sideways or is clipped {where}", not spill, spill)
        clipped = frame.locator(".bk-chat-head, .bk-composer-bar").get_by_role("button").evaluate_all(
            "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth; }).length")
        check(f"no header icon or pill is clipped {where}", clipped == 0, clipped)

    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "light" if "Light" in theme else "dark"
        for width in (300, 500, 900):
            editor.resize(width)
            frame = editor.open_chat()
            frame.locator(".bk-markdown pre").scroll_into_view_if_needed()
            time.sleep(1)
            shot(page, f"layout-{tone}-{width}")
            measure(frame, f"at {width}px ({theme})")
    editor.resize(320)
    # A full editor tab, with the side bar out of the way.
    editor.command("Brokspace: Open the Assistant in the Editor")
    tab = until(lambda: next((f for f in editor.frames() if not f.locator(".bk-workspace-tab").count()), None), 20)
    check("the Assistant opens in an editor tab", tab)
    if tab:
        # One editor group and no side bars: the whole window.
        editor.command("View: Single Column Editor Layout")
        bars = ["Control+b", "Control+Alt+b"] if SECONDARY else ["Control+b"]
        for key in bars:
            page.keyboard.press(key)
        time.sleep(1)
        box = tab.locator(".bk-composer textarea").first
        box.fill("how are sessions checked?")
        box.press("Enter")
        check("the editor tab answers", until(lambda: tab.locator(".bk-markdown table").count(), 30))
        time.sleep(1)
        shot(page, "layout-light-editor")
        wide = tab.evaluate("innerWidth")
        check("the editor tab is wide", wide > 900, wide)
        measure(tab, "in an editor tab")
        for key in bars:
            page.keyboard.press(key)
        page.keyboard.press("Control+w")
        time.sleep(1)
    settings.write_text(json.dumps(base))
    answer[0] = ANSWER
    long_words(editor)


def long_words(editor):
    """Words with no space, such as a path in an error, wrap in a 170 px side bar (#167)."""
    editor.open_chat()
    editor.resize(170)
    editor.action("New session").click()
    # The error of an unknown Quick Skill repeats its name, in the steps and under the answer.
    say(editor, "/skill nothing-" + "x" * 160 + " go")
    frame = editor.chat()
    check("the error of the long name is shown", until(lambda: frame.locator(".bk-turn-error").count(), 30), editor.text()[-300:])
    wide, room = frame.locator(".bk-chat-log").evaluate("(e) => [e.scrollWidth, e.clientWidth]")
    check("a word longer than a 170px side bar wraps in the conversation", wide <= room + 1, (wide, room))
    shot(editor.page, "layout-long-words-170")
    editor.action("New session").click()
    editor.resize(320)


# The words that make a search, and the question that does not (#161).
SEARCH_WORDS = "check_session"
ASK_WORDS = "how are sessions checked?"
KINDS = ["All", "Questions", "Searches", "Memories"]


def route(frame):
    """Which of Auto, Ask and Search the message box is on."""
    names = frame.get_by_role("radio").evaluate_all(
        "(all) => all.filter((e) => e.getAttribute('aria-checked') === 'true').map((e) => e.getAttribute('aria-label'))")
    return names[0] if len(names) == 1 else names


def say(editor, text):
    """One message from the box; waits for the turn to end."""
    frame = editor.chat()
    turns = frame.locator(".bk-turn").count()
    editor.box().fill(text)
    editor.box().press("Enter")
    until(lambda: frame.locator(".bk-turn").count() == turns + 1, 10)
    until(lambda: frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 60)
    return frame.locator(".bk-turn").last


def history_entries(frame):
    return frame.locator("#bk-panel-history .bk-history-item").count()


def unified_assistant(editor, ws, user):
    """One message box for search and ask, and one History for both (#161)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    settings.write_text(json.dumps({**base, "brokspace.chat.saveSessions": True}))
    time.sleep(2)
    # A file open in the editor: the keys go to it, and the selection commands have something to read.
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    editor.resize(420)
    frame = editor.open_chat()
    editor.action("New session").click()
    time.sleep(1)

    radios = frame.get_by_role("radio").evaluate_all("(all) => all.map((e) => e.getAttribute('aria-label'))")
    check("the message box has Auto, Ask and Search", radios == ["Auto", "Ask", "Search"], radios)
    check("it starts on Auto", route(frame) == "Auto", route(frame))
    check("the box says it takes both", "Ask or search" in (editor.box().get_attribute("placeholder") or ""),
          editor.box().get_attribute("placeholder"))

    asked = len(requests)
    found = say(editor, SEARCH_WORDS)
    check("a few words are searched by the Assistant: results with their sources",
          until(lambda: found.locator(".bk-source").count() >= 1, 20) and "results" in found.inner_text().lower(), found.inner_text()[:300])
    check("a search sends nothing to the model", len(requests) == asked, requests[asked:])
    check("the result is a file of the workspace", "auth.py" in found.inner_text(), found.inner_text()[:300])
    check("the Assistant offers to ask instead", found.get_by_role("button", name="Ask instead").count() == 1)
    shot(page, "unified-search")

    found.get_by_role("button", name="Ask instead").click()
    until(lambda: len(requests) > asked, 30)
    check("Ask instead sends the same words to the model", len(requests) > asked)
    until(lambda: frame.locator(".bk-turn").count() == 2 and frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 30)
    check("the answer cites its sources", "Sessions are checked" in frame.locator(".bk-turn").last.inner_text())

    asked = len(requests)
    answered = say(editor, ASK_WORDS)
    check("a question is answered by the model", "Sessions are checked" in answered.inner_text() and len(requests) > asked,
          answered.inner_text()[:300])
    check("and offers to search instead", answered.get_by_role("button", name="Search instead").count() == 1)

    # A file name or a name with a dot is looked up, even when it starts with a question word.
    asked = len(requests)
    named = say(editor, "is.valid")
    check("a single name such as is.valid is searched, not sent to the model", len(requests) == asked, requests[asked:])
    check("and the turn offers to ask instead", named.get_by_role("button", name="Ask instead").count() == 1)

    # Retrying an auto-routed turn leaves the choice to the Assistant, so it keeps its other button.
    asked = len(requests)
    turns = frame.locator(".bk-turn").count()
    frame.locator(".bk-turn").nth(turns - 2).get_by_role("button", name="Retry").click()
    until(lambda: frame.locator(".bk-turn").count() == turns + 1 and frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 60)
    check("Retry on a question asked again by the model", len(requests) > asked)
    check("and the new turn still offers 'Search instead'",
          frame.locator(".bk-turn").last.get_by_role("button", name="Search instead").count() == 1)

    # Choosing a route by hand: nothing is guessed any more.
    frame.get_by_role("radio", name="Search").click()
    check("Search is chosen", route(frame) == "Search", route(frame))
    check("the box asks for words to search", "Search by meaning" in (editor.box().get_attribute("placeholder") or ""))
    asked = len(requests)
    forced = say(editor, ASK_WORDS)
    check("on Search even a question only searches",
          len(requests) == asked and ("in the index" in forced.inner_text() or "No results" in forced.inner_text()), forced.inner_text()[:300])
    check("a chosen route has no 'instead' button", forced.get_by_role("button", name="Ask instead").count() == 0)

    frame.get_by_role("radio", name="Ask").click()
    asked = len(requests)
    forced = say(editor, SEARCH_WORDS)
    check("on Ask even a few words go to the model", len(requests) > asked and "Sessions are checked" in forced.inner_text(),
          forced.inner_text()[:300])

    # Arrow keys move along the three, as in any radio group.
    frame.get_by_role("radio", name="Ask").focus()
    page.keyboard.press("ArrowRight")
    check("the arrow keys move between the routes", until(lambda: route(frame) == "Search", 5), route(frame))
    frame.get_by_role("radio", name="Search").focus()
    page.keyboard.press("Home")
    check("Home moves to the first route", until(lambda: route(frame) == "Auto", 5), route(frame))
    page.keyboard.press("End")
    check("End moves to the last route", until(lambda: route(frame) == "Search", 5), route(frame))
    size = frame.get_by_role("radio", name="Auto").bounding_box()
    check("a route is at least 24px tall to touch", size and size["height"] >= 24, size)
    frame.get_by_role("radio", name="Auto").click()

    note = say(editor, "/remember sessions are checked in src/auth")
    check("/remember still saves a note", "Remembered" in note.inner_text(), note.inner_text()[:300])
    slash = say(editor, "/search auth")
    check("/search still lists what the index finds", "in the index" in slash.inner_text(), slash.inner_text()[:300])

    # One History for all of it.
    frame.locator("#bk-tab-history").click()
    history = frame.locator("#bk-panel-history")
    check("History opens with its filters", until(lambda: history.get_by_role("button", name=re.compile("^Searches")).count(), 10))
    kinds = history.locator(".bk-history-kind").evaluate_all(
        "(all) => all.map((e) => [...e.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim())")
    check("History is filterable by kind", kinds == KINDS, kinds)
    check("one session holds the questions, the searches and the memory",
          until(lambda: history_entries(frame) == 1, 10), history_entries(frame))
    shown = history.locator(".bk-history-item").first.inner_text()
    check("it counts the questions, searches and memories", all(word in shown for word in ("questions", "searches", "1 memory")), shown)
    check("it lists what was asked, searched and remembered",
          all(word in shown for word in (SEARCH_WORDS, ASK_WORDS)), shown)
    shot(page, "unified-history")
    history.get_by_role("button", name=re.compile("^Memories")).click()
    check("filtering on Memories lists the note",
          until(lambda: "sessions are checked in src/auth" in history.inner_text() and ASK_WORDS not in history.locator(".bk-history-entries").inner_text(), 10),
          history.inner_text()[:300])
    shot(page, "unified-history-memories")
    # The kinds work from the keyboard, and say how many they hold.
    history.get_by_role("button", name=re.compile("^All")).focus()
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    page.keyboard.press("Tab")
    page.keyboard.press("Space")
    check("Tab and Space choose a kind",
          until(lambda: history.get_by_role("button", name=re.compile("^Memories")).get_attribute("aria-pressed") == "true", 5))
    named = history.get_by_role("button", name=re.compile("^Memories")).get_attribute("aria-label") or ""
    check("a kind is named with its count, not run into it", re.fullmatch(r"Memories: \d+", named) is not None, named)
    history.get_by_role("button", name=re.compile("^Searches")).click()
    icons = lambda: history.locator(".bk-history-entry .codicon").evaluate_all("(all) => all.map((e) => e.className)")  # noqa: E731
    check("every entry listed under Searches is a search",
          until(lambda: icons() and all("codicon-search" in name for name in icons()), 10), icons())
    history.get_by_role("button", name=re.compile("^All")).click()
    history.get_by_label("Search history").fill("zzzzzz-nothing")
    check("a search with no match says so", until(lambda: "Nothing in the history matches" in history.inner_text(), 10),
          history.inner_text()[:200])
    history.get_by_label("Search history").fill("")
    history.locator(".bk-history-open").first.click()
    check("opening a session shows it in the Assistant",
          until(lambda: frame.locator("#bk-tab-chat").get_attribute("aria-selected") == "true"
                and frame.locator(".bk-turn").count() >= 6, 10), frame.locator(".bk-turn").count())
    check("with the searches in it", frame.locator(".bk-turn", has_text="in the index").count() >= 2)

    # The two commands open this same box.
    editor.command("Brokspace: Ask Brokspace")
    check("Ask Brokspace opens the Assistant on Ask, with no picker",
          until(lambda: route(editor.chat()) == "Ask", 10) and not page.locator(".quick-input-widget").is_visible(), route(editor.chat()))
    check("and the message box has the focus",
          until(lambda: editor.chat().evaluate("document.activeElement && document.activeElement.tagName") == "TEXTAREA", 10))
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    time.sleep(1)
    page.keyboard.press("Control+End")
    page.keyboard.press("Shift+Control+ArrowLeft")
    editor.box().fill("")
    editor.command("Brokspace: Search the Workspace")
    check("Search the Workspace opens the Assistant on Search",
          until(lambda: route(editor.chat()) == "Search", 10), route(editor.chat()))
    check("with the selected words in the box",
          until(lambda: editor.box().input_value().strip() != "", 10), editor.box().input_value())
    # Words already in the box are the person's: a command does not replace them with the selection.
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    page.keyboard.press("Control+End")
    page.keyboard.press("Shift+Control+ArrowLeft")
    editor.box().fill("words I was writing")
    editor.command("Brokspace: Search the Workspace")
    time.sleep(1)
    check("Search the Workspace keeps a draft in the box", editor.box().input_value() == "words I was writing", editor.box().input_value())
    editor.box().fill("")

    frame.get_by_role("radio", name="Auto").click()
    unified_looks(editor, user, base)
    unified_contrast(editor, user, base)
    settings.write_text(json.dumps(base))
    editor.resize(320)


def in_view(frame, locator):
    """Whether the element is wholly inside the visible part of the conversation."""
    box, log = locator.bounding_box(), frame.locator(".bk-chat-log").bounding_box()
    return bool(box and log and box["y"] >= log["y"] - 1 and box["y"] + box["height"] <= log["y"] + log["height"] + 1)


def hits(ws, env):
    """The paths brok finds for the words of the search, best first."""
    found = subprocess.run(["brok", "search", "--json", "-n", "30", SEARCH_WORDS], cwd=ws, env=env, capture_output=True, text=True)
    try:
        return [hit["path"] for hit in json.loads(found.stdout)["hits"]]
    except (ValueError, KeyError):
        return []


def search_results_view(editor, ws, user, env):
    """A search shows its first (best) result, not the end of its list; an answer still follows the end of the conversation."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    settings.write_text(json.dumps({**base, "brokspace.chat.saveSessions": False}))
    # Many files with the same word: more results than a side bar shows at once.
    for number in range(24):
        (ws / f"src/session_{number:02d}.py").write_text(
            f'def check_session_{number:02d}(request):\n    """Check the session {number} of a request."""\n    return request.session_{number}\n')
    check("brok indexes them", until(lambda: len(hits(ws, env)) >= 20, 60), hits(ws, env))
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    try:
        for width in (420, 170):
            editor.resize(width)
            frame = editor.open_chat()
            editor.action("New session").click()
            time.sleep(1)
            for number in (1, 2):
                best = hits(ws, env)[0]
                found = say(editor, SEARCH_WORDS)
                where = f"at {width}px, search {number}"
                results = found.locator(".bk-source").count()
                check(f"the search lists several results {where}", results >= 5, results)
                overflow = frame.evaluate("() => { const e = document.querySelector('.bk-chat-log'); return e.scrollHeight > e.clientHeight; }")
                check(f"the conversation is longer than the view {where}", overflow)
                sources = found.locator(".bk-source")
                check(f"the first result is in view {where}", in_view(frame, sources.first), sources.first.bounding_box())
                check(f"it is the best match brok found {where}", pathlib.PurePath(best).name in sources.first.inner_text(),
                      (best, sources.first.inner_text()))
                check(f"the question is in view above it {where}", in_view(frame, found.locator(".bk-question")),
                      found.locator(".bk-question").bounding_box())
                check(f"the list is not left at its end {where}", not in_view(frame, sources.last), sources.last.bounding_box())
                # Keyboard and screen reader: focus stays in the box; the result count is announced; the log stays a log.
                check(f"the focus is still in the message box {where}",
                      frame.evaluate("document.activeElement && document.activeElement.tagName") == "TEXTAREA")
                spoken = frame.locator(".bk-chat-log > .bk-sr-only")
                check(f"the screen reader hears the number of results {where}",
                      until(lambda: re.search(r"Search done, \d+ results", spoken.inner_text()), 5), spoken.inner_text())
                check(f"the conversation is still a log, not announced as it scrolls {where}",
                      frame.locator(".bk-chat-log").get_attribute("role") == "log"
                      and frame.locator(".bk-chat-log").get_attribute("aria-live") == "off")
                if number == 2:
                    shot(page, f"search-results-{width}")
                buttons = found.locator(".bk-source")
                buttons.last.scroll_into_view_if_needed()
                check(f"the last result can be reached by scrolling {where}", in_view(frame, buttons.last))
            # An answer keeps the old behaviour: the view follows the end.
            answered = say(editor, ASK_WORDS)
            check(f"an answer still scrolls to the end of the conversation at {width}px",
                  until(lambda: in_view(frame, answered.locator(".bk-turn-foot")), 5) and "Sessions are checked" in answered.inner_text(),
                  answered.inner_text()[:200])
            # Searching again, after an answer, shows the new results from their first one.
            found = say(editor, SEARCH_WORDS)
            check(f"a search after an answer starts at its first result at {width}px",
                  in_view(frame, found.locator(".bk-source").first), found.locator(".bk-source").first.bounding_box())
    finally:
        for number in range(24):
            (ws / f"src/session_{number:02d}.py").unlink(missing_ok=True)
        until(lambda: len(hits(ws, env)) < 5, 60)
        settings.write_text(json.dumps(base))
        editor.resize(320)


def unified_looks(editor, user, base):
    """Screenshots of the box with a search, and of History: narrow and wide, dark and light (#161)."""
    page = editor.page
    settings = user / "User/settings.json"
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "brokspace.chat.saveSessions": True, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "light" if "Light" in theme else "dark"
        page.locator(".editor-instance .monaco-editor .view-lines").first.click()
        for width in (170, 520):
            editor.resize(width)
            frame = editor.open_chat()
            frame.locator("#bk-tab-chat").click()
            frame.get_by_role("radio", name="Auto").click()
            editor.action("New session").click()
            time.sleep(1)
            say(editor, SEARCH_WORDS)
            time.sleep(1)
            frame.locator(".bk-turn").first.scroll_into_view_if_needed()
            shot(page, f"unified-search-{tone}-{width}")
            spill = frame.evaluate(SPILL)
            check(f"the box and a search fit at {width}px ({theme})", not spill, spill)
            clipped = frame.locator(".bk-chat-head, .bk-composer-bar, .bk-route").get_by_role("button").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth; }).length")
            radios = frame.get_by_role("radio").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth || r.left < 0; }).length")
            check(f"no route or header button is clipped at {width}px ({theme})", clipped == 0 and radios == 0, (clipped, radios))
            frame.locator("#bk-tab-history").click()
            time.sleep(1)
            shot(page, f"unified-history-{tone}-{width}")
            over = frame.evaluate(OVERFLOW)
            check(f"History scrolls no sideways at {width}px ({theme})", not over, over)
            cut = frame.locator("#bk-panel-history .bk-history-kind, #bk-panel-history .bk-history-open").evaluate_all(
                "(all) => all.filter((e) => e.getBoundingClientRect().right > innerWidth + 1).length")
            check(f"nothing in History is cut at {width}px ({theme})", cut == 0, cut)
            frame.locator("#bk-tab-chat").click()
    settings.write_text(json.dumps(base))


def unified_contrast(editor, user, base):
    """The selected route and kind are drawn in a high-contrast theme (#161)."""
    page = editor.page
    settings = user / "User/settings.json"
    for theme in ("Default High Contrast", "Default High Contrast Light"):
        settings.write_text(json.dumps({**base, "brokspace.chat.saveSessions": True, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "hc-light" if "Light" in theme else "hc"
        editor.resize(420)
        frame = editor.open_chat()
        frame.locator("#bk-tab-chat").click()
        frame.get_by_role("radio", name="Auto").click()
        outline = frame.locator(".bk-route-on").evaluate("(e) => getComputedStyle(e).outlineStyle")
        check(f"the selected route has an outline ({theme})", outline not in ("none", ""), outline)
        shot(page, f"unified-search-{tone}")
        frame.locator("#bk-tab-history").click()
        time.sleep(1)
        outline = frame.locator(".bk-history-kind-on").evaluate("(e) => getComputedStyle(e).outlineStyle")
        check(f"the selected kind has an outline ({theme})", outline not in ("none", ""), outline)
        shot(page, f"unified-history-{tone}")
        frame.locator("#bk-tab-chat").click()
    settings.write_text(json.dumps(base))


def code_editor(page):
    """Puts the keyboard in a code editor, opening a file when none is."""
    lines = page.locator(".editor-instance .monaco-editor .view-lines")
    if not lines.count():
        release_webview_focus(page)
        page.keyboard.press("Control+p")
        page.keyboard.type("main.py")
        time.sleep(1)
        page.keyboard.press("Enter")
        until(lambda: lines.count(), 15)
    lines.first.click()


def hub_shard(ws):
    """A skill shard on disk, as someone developing one has it, asking for a few permissions."""
    folder = ws.parent / "shards" / "hub-demo"
    (folder / "skills/demo").mkdir(parents=True, exist_ok=True)
    (folder / "skills/demo/SKILL.md").write_text("---\nname: demo\ndescription: A demo Quick Skill.\n---\n\nSay hello.\n")
    (folder / "shard.json").write_text(json.dumps({
        "name": "hub-demo", "version": "0.3.1", "description": "A demo shard installed from a folder.",
        "license": "MIT", "brok": ">=0.1.0", "skills": ["skills"],
        # What a person should weigh before installing: the network, other programs and writes are marked.
        "permissions": {"network": True, "process": ["git"], "filesystem": {"read": ["src"], "write": ["dist"]}},
    }, indent=2) + "\n")
    return folder


def ghost_shard(ws, env):
    """A shard with a program, installed and then its program deleted: brok says its state is missing-binary."""
    folder = ws.parent / "shards" / "ghost"
    (folder / "bin").mkdir(parents=True, exist_ok=True)
    (folder / "bin/ghost").write_text("#!/bin/sh\nexit 0\n")
    (folder / "bin/ghost").chmod(0o755)
    (folder / "shard.json").write_text(json.dumps({
        "name": "ghost", "version": "0.1.0", "description": "A shard whose program went missing.",
        "license": "MIT", "brok": ">=0.1.0", "entrypoint": "bin/ghost", "runtime": "native",
    }, indent=2) + "\n")
    subprocess.run(["brok", "shard", "install", "--yes", str(folder)], cwd=ws, env=env, check=True, capture_output=True)
    for binary in pathlib.Path(env["BROKSPACE_HOME"]).glob("workspaces/*/shards/ghost/bin/ghost"):
        binary.unlink()


def malformed_shard(ws):
    """A shard.json from a folder nobody vetted: every field the tab draws is the wrong type."""
    folder = ws.parent / "shards" / "malformed"
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "shard.json").write_text(json.dumps({
        "name": "malformed", "version": "1.0.0", "description": {"text": "an object"}, "authors": [{"name": "x"}],
        "license": {"id": "MIT"}, "permissions": {"network": "yes", "process": {"0": "git"}, "filesystem": 3},
    }))
    return folder


def has_consent_stdio(ws, env):
    """Whether this brok can show the consent screen of a shard install (brok 0.29.0)."""
    done = subprocess.run(["brok", "shard", "install", "--help"], cwd=ws, env=env, capture_output=True, text=True)
    return "--consent-stdio" in done.stdout


def shard_hub(editor, ws, user, env):
    """The Shard Hub tab: installed shards, install from a folder, enable, remove, and the catalog coming soon (#162)."""
    page = editor.page
    code_editor(page)
    frame = editor.open_chat()
    tabs = [t.strip() for t in frame.locator(".bk-workspace-tab").all_inner_texts()]
    check("Shard Hub is the tab after History", tabs[:3] == ["Assistant", "History", "Shard Hub"], tabs)
    editor.command("Brokspace: Show the Shard Hub")
    check("Show the Shard Hub opens its tab",
          until(lambda: frame.locator("#bk-tab-hub").get_attribute("aria-selected") == "true", 10))
    panel = frame.locator("#bk-panel-hub")
    check("the Installed part lists the shard that ships with brok",
          until(lambda: panel.locator('[data-shard="brok-agent"]').count(), 20), panel.inner_text())
    check("it is marked as built in and cannot be removed",
          "Built in" in panel.locator('[data-shard="brok-agent"]').inner_text()
          and not panel.locator('[data-shard="brok-agent"]').get_by_role("button", name="Remove").count())
    soon = panel.locator("#bk-hub-online").locator("xpath=..")
    check("the online catalog says Coming soon", "Coming soon" in soon.inner_text(), soon.inner_text())
    external = frame.evaluate("""() => performance.getEntriesByType('resource').map((e) => e.name)
        .filter((n) => /^https?:/.test(n) && !/vscode-cdn|127[.]0[.]0[.]1|localhost/.test(n))""")
    check("the tab asks the network for nothing", not external, external)
    shot(page, "hub-installed")

    # Details of a shard: what it asks for.
    agent = panel.locator('[data-shard="brok-agent"]')
    agent.get_by_role("button", name="Details").click()
    check("Details lists the permissions of a shard",
          until(lambda: "Permissions" in agent.inner_text(), 20), agent.inner_text())
    shot(page, "hub-details")
    check("the built-in source is said in words", "Built in with brok" in agent.inner_text() and "builtin" not in agent.inner_text(),
          agent.inner_text())
    agent.get_by_role("button", name="Details of brok-agent").click()
    # The shard that ships with brok is not switched off by one click.
    config = ws / ".brokspace/brok.yml"
    agent.get_by_role("button", name="Disable brok-agent").click()
    dialog = page.locator(".monaco-dialog-box")
    check("Disable asks first for the shard that ships with brok",
          until(lambda: dialog.is_visible() and "brok-agent" in dialog.inner_text(), 20))
    shot(page, "hub-disable-builtin")
    dialog.get_by_role("button", name="Cancel").click()
    time.sleep(1)
    check("Cancel leaves it on", "Disabled" not in agent.inner_text()
          and not re.search(r"brok-agent:\s*\n\s*enabled: false", config.read_text() if config.exists() else ""), agent.inner_text())
    check("no restart is offered for a change that was not made", "Restart Brokspace" not in panel.inner_text(), panel.inner_text()[:200])

    # Install from a folder: the permissions are shown first, then the dialog asks.
    folder = hub_shard(ws)
    field = panel.get_by_label("Folder with a shard.json")
    field.fill(str(ws.parent / "shards" / "missing"))
    check("a folder that is not there is said so",
          until(lambda: "not a folder" in panel.inner_text(), 10), panel.inner_text()[-300:])
    field.fill(str(ws.parent / "shards"))
    check("a folder without shard.json is said so",
          until(lambda: "no shard.json" in panel.inner_text(), 10), panel.inner_text()[-300:])
    field.fill(str(folder))
    preview = panel.locator(".bk-hub-preview")
    check("the folder's shard is previewed before anything is installed",
          until(lambda: preview.count() and "hub-demo" in preview.inner_text(), 10), panel.inner_text()[-300:])
    check("nothing is installed yet", not panel.locator('[data-shard="hub-demo"]').count())
    notable = preview.locator(".bk-hub-permission-notable")
    check("the network, the program and the write are marked", notable.count() == 3, preview.inner_text())
    check("a marked permission says Warning for a screen reader",
          all("Warning:" in text for text in notable.all_inner_texts()) and "Warning:" not in preview.locator("li").last.inner_text(),
          preview.inner_text())
    shot(page, "hub-preview")
    # Install only ever installs what the field shows: editing the path takes the old preview away at once.
    field.press_sequentially("x")
    check("the preview and its Install button go as soon as the path is edited",
          not preview.count() and not panel.get_by_role("button", name="Install", exact=True).count(),
          panel.inner_text()[-200:])
    field.fill(str(folder))
    check("the preview comes back for the path that is shown", until(lambda: preview.count(), 10))
    consented = has_consent_stdio(ws, env)
    preview.get_by_role("button", name="Install").click()
    if consented:
        # Every install shows the consent screen of brok's own event (#220, #221); Do Not Install is its default.
        check("Install asks first", until(lambda: dialog.is_visible() and "Install hub-demo 0.3.1" in dialog.inner_text(), 30),
              dialog.inner_text() if dialog.count() else "")
        dialog.get_by_role("button", name="Cancel", exact=True).click()
        time.sleep(1)
        check("Cancel installs nothing", not panel.locator('[data-shard="hub-demo"]').count())
        preview.get_by_role("button", name="Install").click()
        until(lambda: dialog.is_visible() and "Install hub-demo 0.3.1" in dialog.inner_text(), 30)
        dialog.get_by_role("button", name="Install", exact=True).click()
    else:
        # An older brok cannot show the consent screen: the extension says so and never falls back to --yes (#221).
        notice = page.locator(".notification-toast", has_text="needs brok")
        check("an older brok is told to upgrade, and nothing is installed",
              until(lambda: notice.count(), 30) and not dialog.count() and not panel.locator('[data-shard="hub-demo"]').count(),
              page.locator(".notification-toast").all_inner_texts())
        # The rest of the phase needs the shard: installed here the way a person with an older brok would.
        subprocess.run(["brok", "shard", "install", "--yes", str(folder)], cwd=ws, env=env, check=True, capture_output=True)
        editor.command("Brokspace: Refresh Status")
    row = panel.locator('[data-shard="hub-demo"]')
    check("the installed shard is listed", until(lambda: row.count(), 90), panel.inner_text()[-300:])
    if consented:  # what a finished install in the tab leaves; an install made outside it does not
        check("the field is empty again", field.input_value() == "", field.input_value())
    check("a skill shard says it only has Quick Skills", "Quick Skills only" in row.inner_text(), row.inner_text())
    check("it shows its version and description", "0.3.1" in row.inner_text() and "A demo shard" in row.inner_text(), row.inner_text())
    if consented:
        check("the tab offers to restart", "Restart Brokspace" in panel.inner_text(), panel.inner_text()[:300])
    shot(page, "hub-installed-demo")

    # Enable state goes through brok config.
    check("its buttons say which shard they act on",
          all(row.get_by_role("button", name=f"{label} hub-demo").count() == 1 for label in ("Details of", "Disable", "Remove")),
          row.inner_html()[:400])
    row.get_by_role("button", name="Disable hub-demo").click()
    check("Disable switches it off in brok.yml",
          until(lambda: re.search(r"hub-demo:\s*\n\s*enabled: false", config.read_text()), 20), config.read_text()[-300:])
    check("its badge says Disabled", until(lambda: "Disabled" in row.inner_text(), 20), row.inner_text())
    row.get_by_role("button", name="Enable hub-demo").click()
    check("Enable turns it on again in brok.yml and the badge",
          until(lambda: re.search(r"hub-demo:\s*\n\s*enabled: true", config.read_text())
                and "Disabled" not in row.inner_text() and "Quick Skills only" in row.inner_text(), 20),
          (config.read_text()[-120:], row.inner_text()))
    row.get_by_role("button", name="Details of hub-demo").click()
    check("Details of an installed folder shows its source and Quick Skills",
          until(lambda: "hub-demo" in row.inner_text() and "Source" in row.inner_text() and "Quick Skills" in row.inner_text(), 20),
          row.inner_text())
    shot(page, "hub-demo-details")

    # Remove asks first.
    row.get_by_role("button", name="Remove hub-demo").click()
    check("Remove asks first", until(lambda: dialog.is_visible() and "hub-demo" in dialog.inner_text(), 20))
    dialog.get_by_role("button", name="Cancel").click()
    time.sleep(1)
    check("Cancel keeps the shard", row.count() == 1)
    row.get_by_role("button", name="Remove hub-demo").click()
    until(lambda: dialog.is_visible(), 20)
    dialog.get_by_role("button", name="Remove").click()
    check("Remove takes it off the list", until(lambda: not row.count(), 30), panel.inner_text()[:300])
    check("the removal is announced", "hub-demo is removed" in panel.locator('[role="status"]').first.text_content(),
          panel.locator('[role="status"]').first.text_content())
    check("the folder itself is untouched", (folder / "shard.json").is_file())

    # A shard.json with the wrong types is shown as far as it can be, and the other tabs stay.
    field.fill(str(malformed_shard(ws)))
    check("a shard.json with objects for its text is previewed, not fatal",
          until(lambda: preview.count() and "malformed" in preview.inner_text(), 10), panel.inner_text()[-300:])
    check("the other tabs are still there", frame.locator(".bk-workspace-tab").count() == 5
          and frame.locator("#bk-tab-chat").is_visible(), frame.locator(".bk-workspace-tab").count())
    shot(page, "hub-malformed")
    field.fill("")


def hub_looks(editor, ws, env, user):
    """The Shard Hub tab with a shard installed: narrow and wide, dark and light (#162)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    code_editor(page)
    # A second shard, installed from a terminal as a developer would: the tab shows it when it opens.
    folder = hub_shard(ws)
    subprocess.run(["brok", "shard", "install", "--yes", str(folder)], cwd=ws, env=env, check=True, capture_output=True)
    ghost_shard(ws, env)
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "light" if "Light" in theme else "dark"
        for width in (170, 520):
            editor.resize(width)
            frame = editor.open_chat()
            frame.locator("#bk-tab-hub").click()
            panel = frame.locator("#bk-panel-hub")
            until(lambda: panel.locator(".bk-hub-card").count(), 20)
            ghost = panel.locator('[data-shard="ghost"]')
            check(f"a shard without its program says so ({theme}, {width}px)",
                  "Program missing" in ghost.inner_text() and ghost.locator(".codicon-warning").count() == 1, ghost.inner_text())
            panel.locator(".bk-hub-card [aria-expanded]").first.click()
            time.sleep(1)
            panel.evaluate("(e) => e.scrollTo(0, 0)")
            shot(page, f"hub-{tone}-{width}")
            # The marked permissions of a shard about to be installed.
            panel.get_by_label("Folder with a shard.json").fill(str(folder))
            until(lambda: panel.locator(".bk-hub-preview").count(), 10)
            panel.locator(".bk-hub-preview").scroll_into_view_if_needed()
            time.sleep(0.3)
            shot(page, f"hub-{tone}-{width}-preview")
            panel.evaluate("(e) => e.scrollTo(0, e.scrollHeight)")
            time.sleep(0.3)
            shot(page, f"hub-{tone}-{width}-end")
            over = frame.evaluate(OVERFLOW)
            check(f"the Shard Hub scrolls no sideways at {width}px ({theme})", not over, over)
            edge = panel.evaluate("(e) => e.getBoundingClientRect().left + e.clientWidth")
            cut = panel.locator(".bk-hub button, .bk-hub input, .bk-hub-card, .bk-badge").evaluate_all(
                "(all, edge) => all.filter((e) => e.getBoundingClientRect().right > edge + 1 || e.getBoundingClientRect().width < 8)"
                ".map((e) => e.tagName + '.' + e.className)", edge)
            check(f"no control or card of the Shard Hub is cut at {width}px ({theme})", not cut, cut)
            clipped = frame.locator(".bk-workspace-tab").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth; }).length")
            check(f"no side bar tab is clipped with five tabs at {width}px ({theme})", clipped == 0, clipped)
            panel.get_by_label("Folder with a shard.json").fill("")
            panel.locator(".bk-hub-card [aria-expanded]").first.click()
            frame.locator("#bk-tab-chat").click()
    settings.write_text(json.dumps(base))
    for name in ("hub-demo", "ghost"):
        subprocess.run(["brok", "shard", "remove", name], cwd=ws, env=env, capture_output=True)
    editor.resize(320)


@contextlib.contextmanager
def real_size(page):
    """Draws the window no larger than it is: under xvfb a click below its real edge reaches no webview."""
    drawn = page.viewport_size
    real = page.evaluate("[outerWidth, outerHeight]")
    fits = real[0] < drawn["width"] or real[1] < drawn["height"]
    if fits:
        page.set_viewport_size({"width": min(real[0], drawn["width"]), "height": min(real[1], drawn["height"])})
        time.sleep(1)
    try:
        yield
    finally:
        if fits:
            page.set_viewport_size(drawn)


def fold_other_views(page):
    """Folds the views under the Assistant: it gets the height of the side bar, as a person narrowing it would give it."""
    others = page.locator('.pane-header[aria-expanded="true"]:visible').filter(has_not_text=re.compile("^\\s*Assistant", re.I))
    for _ in range(8):
        if not others.count():
            break
        others.first.click()
        time.sleep(0.3)


def in_real_size(editor, phase, *args):
    with real_size(editor.page):
        phase(editor, *args)


def levels(editor, ws, env):
    """The level: the selector next to +, /level for one conversation, and the command.

    With a brok that has `brok level` (0.22, or a staging build that still
    prints 0.21.0), the levels; with the released brok 0.21.0, its older
    collaboration modes through the same menu; with an older brok, nothing.
    """
    page = editor.page

    def run(command):
        result = subprocess.run(["brok", command, "current", "--json"], cwd=ws, env=env, capture_output=True, text=True)
        try:
            return json.loads(result.stdout) if result.returncode == 0 else None
        except ValueError:
            return None

    has_levels = (run("level") or {}).get("level", "missing") != "missing"
    has_modes = not has_levels and (run("mode") or {}).get("mode", "missing") != "missing"
    stored = (lambda: run("level")) if has_levels else (lambda: run("mode"))  # noqa: E731

    frame = editor.open_chat()
    frame.locator(".bk-workspace-tab").nth(0).click()
    page.keyboard.press("Control+Alt+n")
    time.sleep(1)
    pill = frame.locator(".bk-level-pill")
    pill_text = lambda: "".join(pill.locator(".bk-pill-text").all_inner_texts())  # noqa: E731
    picker = page.locator(".quick-input-widget")
    radios = frame.get_by_role("menuitemradio")
    names = lambda: [text.split("\n")[0].strip() for text in radios.all_inner_texts()]  # noqa: E731

    def say(text, expect):
        editor.box().fill(text)
        editor.box().press("Enter")
        return until(lambda: expect in editor.text(), 20)

    if not has_levels and not has_modes:
        time.sleep(3)
        check("without brok level, the chat shows no level menu", pill.count() == 0, pill.count())
        check("without brok level, /level says which brok to get", say("/level copilot", "Levels need brok"),
              editor.text()[-300:])
        shot(page, "level-upgrade-hint")
        return

    check("the level selector is in the message box", until(lambda: pill.count() and pill.first.is_visible(), 20))
    plus = frame.locator(".bk-composer-bar .bk-context-button").bounding_box()
    box = pill.bounding_box()
    check("the level selector sits right after +", 0 <= box["x"] - (plus["x"] + plus["width"]) <= 12, (plus, box))
    check("the default (no level) is in effect at first",
          until(lambda: pill_text() == "Default" and pill.get_attribute("title").startswith("Default level"), 10), pill_text())

    if has_modes:
        check("with brok 0.21 the menu says the brok is older", "older brok" in (pill.get_attribute("title") or ""),
              pill.get_attribute("title"))
        pill.click()
        check("the menu lists the default and brok 0.21's modes",
              until(lambda: names() == ["Default", "junior", "pleno", "senior", "specialist"], 10), names())
        check("the menu hints that upgrading brings levels",
              frame.locator(".bk-nav-menu", has_text="upgrade for levels").count() > 0)
        shot(page, "mode-older-brok-menu")
        frame.get_by_role("menuitemradio", name=re.compile("^senior")).click()
        check("choosing senior stores it with brok mode",
              until(lambda: (stored() or {}).get("mode") == "senior", 15), stored())
        check("/level copilot maps to pleno on the older brok",
              say("/level copilot", "Level for this conversation: pleno"), editor.text()[-300:])
        check("/level on the older brok names the upgrade", "Upgrade to brok 0.22.0" in editor.text(), editor.text()[-300:])
        asked = len(requests)
        check("a question is answered", say("how are sessions checked?", "Sessions are checked"))
        policy = " ".join(requests[asked:])
        check("the question carries the pleno mode policy", "Collaboration mode: pleno" in policy, policy[:300])
        shot(page, "mode-older-brok-override")
        check("/mode default goes back", say("/mode default", "Back to the stored level"))
        subprocess.run(["brok", "mode", "clear"], cwd=ws, env=env, capture_output=True)
        return

    pill.click()
    check("the menu lists Default and the three levels",
          until(lambda: names() == ["Default", "Level 1 Guided", "Level 2 Copilot", "Level 3 Autonomous"], 10), names())
    check("each level has a short description",
          "Checkpoints" in frame.locator(".bk-nav-menu").inner_text(), frame.locator(".bk-nav-menu").inner_text()[:300])
    menu = frame.locator(".bk-nav-menu")
    left, right, view = menu.evaluate("(e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, innerWidth]; }")
    check("the menu fits in the side bar", left >= 0 and right <= view + 1, (left, right, view))
    check("the menu says what a level does not change", "never what it may do" in menu.inner_text(), menu.inner_text())
    focused = lambda: frame.evaluate("() => document.activeElement.textContent")  # noqa: E731
    check("the menu opens on the level in effect", until(lambda: focused().startswith("Default"), 10), focused())
    shot(page, "level-menu")
    # By keyboard only: Escape returns to the selector, Enter opens, arrows move, Enter chooses.
    page.keyboard.press("Escape")
    check("Escape closes the menu and returns to the selector",
          until(lambda: not menu.count() and frame.evaluate("() => document.activeElement.className").find("bk-level-pill") >= 0, 10))
    page.keyboard.press("Enter")
    until(lambda: focused().startswith("Default"), 10)
    page.keyboard.press("ArrowDown")
    page.keyboard.press("ArrowDown")
    page.keyboard.press("Enter")
    check("choosing Level 2 Copilot by keyboard stores it for this workspace",
          until(lambda: stored() == {"level": "copilot", "number": 2, "focus": None, "source": "workspace"}, 15), stored())
    check("the selector shows Copilot", until(lambda: pill_text() == "Copilot", 10), pill_text())
    status = frame.locator(".bk-composer-bar [role=status]")
    check("a screen reader hears the new level",
          until(lambda: status.inner_text() == "Level: Level 2 Copilot, for this workspace", 10), status.all_inner_texts())
    subprocess.run(["brok", "level", "set", "guided"], cwd=ws, env=env, check=True, capture_output=True)
    check("`brok level set` in a terminal shows in the selector", until(lambda: pill_text() == "Guided", 15), pill_text())

    # A narrow side bar keeps the selector, the model and no sideways scroll.
    fold_other_views(page)
    editor.resize(170)
    frame = editor.chat()
    time.sleep(1)
    width = lambda e: e.evaluate("(x) => [x.scrollWidth, x.clientWidth]")  # noqa: E731
    wide, room = width(pill.locator(".bk-pill-text"))
    check("at 170px the level is shown whole", wide <= room and pill.is_visible(), (wide, room))
    model = frame.locator(".bk-composer-bar .bk-nav .bk-pill:not(.bk-level-pill)")
    check("at 170px the model can still be seen", model.bounding_box()["width"] > 60, model.bounding_box())
    for button, name in ((pill, "level"), (model, "model"), (frame.locator(".bk-context-button"), "context")):
        button.click()
        left, right, view = menu.evaluate("(e) => { const r = e.getBoundingClientRect(); return [r.left, r.right, innerWidth]; }")
        check(f"at 170px the {name} menu fits in the side bar", left >= 0 and right <= view + 1, (left, right, view))
        if name == "level":
            wide, room = width(menu)
            check("at 170px the level menu does not scroll sideways", wide <= room + 1, (wide, room))
            shot(page, "level-menu-170")
        page.keyboard.press("Escape")
    check("at 170px nothing scrolls sideways", not frame.evaluate(OVERFLOW), frame.evaluate(OVERFLOW))
    shot(page, "level-selector-170")
    editor.resize(320)
    frame = editor.chat()

    editor.command("Brokspace: Choose Level")
    check("the command lists the levels with descriptions",
          until(lambda: picker.is_visible() and "Level 3 Autonomous" in picker.inner_text() and "Full-scale" in picker.inner_text(), 15))
    shot(page, "level-command")
    picker.locator(".monaco-list-row", has_text="Level 3 Autonomous").first.click()
    check("any level offers an optional focus", until(lambda: "No focus" in picker.inner_text(), 15))
    picker.locator(".monaco-list-row", has_text="security").first.click()
    until(lambda: "This workspace" in picker.inner_text(), 10)
    picker.locator(".monaco-list-row", has_text="This workspace").first.click()
    check("the level and its focus are stored",
          until(lambda: stored() == {"level": "autonomous", "number": 3, "focus": "security", "source": "workspace"}, 15), stored())
    check("the menu shows the focus", until(lambda: pill_text() == "Autonomous · security", 10), pill_text())

    editor.box().fill("/level ")
    slash = frame.locator(".bk-slash-item")
    check("/level offers the levels", until(lambda: slash.count() >= 4 and "/level guided" in slash.first.inner_text(), 10),
          slash.all_inner_texts() if slash.count() else [])
    shot(page, "level-slash")
    check("/level 1 changes the level of this conversation", say("/level 1", "Level for this conversation: Level 1 Guided"),
          editor.text()[-300:])
    check("the menu shows the level of this conversation",
          until(lambda: pill_text() == "Guided" and "bk-level-override" in (pill.get_attribute("class") or ""), 10),
          pill_text())
    check("the stored level is left alone", stored()["level"] == "autonomous", stored())
    asked = len(requests)
    check("a question at Level 1 is answered", say("how are sessions checked?", "Sessions are checked"))
    policy = " ".join(requests[asked:])
    check("the question carries the guided policy, not the stored one",
          "Level: guided" in policy and "Level: autonomous" not in policy, policy[:300])
    shot(page, "level-override")
    check("/mode still works as an alias", say("/mode default", "Back to the stored level"))
    check("the menu shows the stored level again", until(lambda: pill_text() == "Autonomous · security", 10), pill_text())

    say("/level guided", "Level for this conversation: Level 1 Guided")
    pill.click()
    check("the menu marks the level of this conversation",
          until(lambda: frame.locator("[role=menuitemradio][aria-checked=true]").inner_text().startswith("Level 1 Guided"), 10))
    frame.get_by_role("menuitemradio", name=re.compile("^Level 2 Copilot")).click()
    check("a level picked in the selector replaces the one of the conversation",
          until(lambda: pill_text() == "Copilot" and "bk-level-override" not in (pill.get_attribute("class") or ""), 15),
          pill_text())

    # Your default applies once the workspace has none: Default says so and offers to remove it.
    subprocess.run(["brok", "level", "set", "autonomous", "--user"], cwd=ws, env=env, check=True, capture_output=True)
    pill.click()
    frame.get_by_role("menuitemradio", name=re.compile("^Default")).click()
    toast = page.locator(".notification-toast", has_text="Your default level")
    check("Default says your default level still applies", until(lambda: toast.count(), 15))
    check("the selector shows your default", until(lambda: pill_text() == "Autonomous", 10), pill_text())
    toast.get_by_role("button", name="Remove my default level").click()
    check("removing it leaves Default", until(lambda: pill_text() == "Default" and stored()["level"] is None, 15),
          (pill_text(), stored()))

    pill.click()
    frame.get_by_role("menuitemradio", name=re.compile("^Default")).click()
    check("Default removes the workspace level",
          until(lambda: stored() == {"level": None, "number": None, "focus": None, "source": None}, 15), stored())
    check("the menu shows the default again", until(lambda: pill_text() == "Default", 10), pill_text())
    shot(page, "level-default")


def skill_shard(root, name, skills):
    """A shard of Quick Skills only, in a folder to install from."""
    folder = root / "skill-shards" / name
    for skill, description in skills:
        (folder / "skills" / skill).mkdir(parents=True)
        (folder / "skills" / skill / "SKILL.md").write_text(
            f"---\nname: {skill}\ndescription: {description}\ndisable-model-invocation: true\n---\n\n# {skill}\nMARKER-{skill}\n")
    (folder / "shard.json").write_text(json.dumps(
        {"name": name, "version": "0.1.0", "description": f"The {name} shard", "skills": ["skills"]}))
    return folder


def shard_commands(editor, ws, env):
    """`#` runs a Quick Skill of an installed shard on a model picked for that run; other `#` text is just text."""
    page = editor.page
    root = ws.parent
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()

    def brok(*args):
        return subprocess.run(["brok", *args], cwd=ws, env=env, capture_output=True, text=True, stdin=subprocess.DEVNULL)

    frame = editor.open_chat()
    editor.action("New session").click()
    box = editor.box()
    slash = frame.locator(".bk-slash-item")
    labels = lambda: [text.split("\n")[0] for text in slash.locator("code").all_inner_texts()]  # noqa: E731
    note = frame.locator(".bk-slash-note")
    run = frame.locator(".bk-shard-run")
    agent = run.locator("select")

    box.fill("#")
    check("with no skill shard, # says so and how to install one",
          until(lambda: "No installed shard has a Quick Skill" in note.inner_text() and "brok shard install" in note.inner_text(), 20),
          editor.text()[-300:])
    check("and offers the Shard Hub", frame.get_by_role("button", name="Open the Shard Hub").count() == 1)
    shot(page, "shard-none")
    for text in ("# A heading", "#12"):
        box.fill(text)
        time.sleep(1)
        check(f"{text!r} is ordinary text: no popup", frame.locator(".bk-slash").count() == 0, editor.text()[-200:])
    box.fill("")

    for name, skills in (("demo-kit", [("alpha-check", "Check the first thing"), ("beta-map", "Map the second thing")]),
                         ("solo-kit", [("gamma-note", "Write a note")])):
        done = brok("shard", "install", str(skill_shard(root, name, skills)), "--yes")
        check(f"the {name} shard installs", done.returncode == 0, done.stderr)
    has_cli = brok("setup", "llm", "--cli", "claude").returncode == 0
    if has_cli:
        brok("config", "set", "llm.default", "ollama")

    box.fill("#")
    check("# lists the installed shards that have Quick Skills, never brok-agent",
          until(lambda: labels() == ["#demo-kit", "#solo-kit"], 20), labels())
    check("the popup is named Shards", frame.get_by_role("listbox", name="Shards").count() == 1)
    shot(page, "shard-list")
    box.press("Enter")
    check("choosing a shard with several Quick Skills lists them",
          until(lambda: labels() == ["#demo-kit/alpha-check", "#demo-kit/beta-map"], 10), labels())
    shot(page, "shard-skills")
    box.press("ArrowDown")
    box.press("Enter")
    check("the Quick Skill is written in the box", box.input_value() == "#demo-kit/beta-map ", box.input_value())
    check("the model for the run is offered, the default first",
          until(lambda: run.count() and agent.locator("option").first.inner_text().startswith("Default: ollama"), 10),
          editor.text()[-300:])
    check("it says the model only answers", "does not edit files or run commands" in run.inner_text(), run.inner_text())
    check("and where the default sends it", "ollama runs on this machine" in run.inner_text(), run.inner_text())
    shot(page, "shard-run")

    asked = len(requests)
    turn = say(editor, "#demo-kit/beta-map how are sessions checked?")
    sent = " ".join(requests[asked:])
    check("the run sends the shard's instructions and the task to the model",
          "MARKER-beta-map" in sent and "how are sessions checked?" in sent and "MARKER-alpha-check" not in sent, sent[:400])
    check("the answer arrives and says who answered", "ollama/" in turn.inner_text(), turn.inner_text()[-300:])

    # Attached context belongs to the next question, not to a run or to the list of Quick Skills.
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    frame = editor.open_chat()
    chips = frame.locator(".bk-chips li")
    frame.locator(".bk-context-button").click()
    frame.get_by_role("menuitem", name="The active file", exact=True).click()
    check("a file is attached", until(lambda: chips.count() == 1, 10))
    box.fill("#solo-kit about it")
    check("the run says attached context is not sent",
          until(lambda: run.count() and "Attached context is not sent" in run.inner_text(), 10), editor.text()[-300:])
    box.fill("")

    asked = len(requests)
    turn = say(editor, "#demo-kit please look")
    check("a shard with several Quick Skills asks which one", "#demo-kit/alpha-check" in turn.inner_text(), turn.inner_text())
    check("and asks no model", len(requests) == asked)
    check("and keeps the attached file for the next question", chips.count() == 1, chips.count())
    chips.get_by_role("button").last.click()
    until(lambda: chips.count() == 0, 10)
    turn = say(editor, "#12 is the issue about sessions, why is it open?")
    check("a message that starts with an issue number is sent as a question",
          "#12 is the issue" in " ".join(requests[asked:]), turn.inner_text()[-300:])

    if has_cli:
        asked_file = root / "claude-asked.txt"
        asked_file.unlink(missing_ok=True)
        before = config.read_text()
        box.fill("#solo-kit say hello")
        check("a shard with one Quick Skill needs no skill name",
              until(lambda: run.count() and "Run gamma-note with" in run.inner_text(), 10), editor.text()[-300:])
        box.press("Tab")
        check("Tab goes from the box to the model", frame.evaluate("() => document.activeElement.tagName") == "SELECT")
        agent.select_option("claude")
        check("the agent CLI says where it sends it", "provider of that CLI" in run.inner_text(), run.inner_text())
        shot(page, "shard-run-cli")
        count = frame.locator(".bk-turn").count()
        box.focus()
        box.press("Enter")
        until(lambda: frame.locator(".bk-turn").count() == count + 1, 10)
        turn = frame.locator(".bk-turn").last
        check("the picked agent CLI answers", until(lambda: "Stand-in Claude says hello" in turn.inner_text(), 60),
              turn.inner_text())
        check("it received the shard's instructions", "MARKER-gamma-note" in asked_file.read_text(), asked_file.read_text()[:300])
        check("brok.yml is not changed by the run", config.read_text() == before)
        check("the turn names the agent CLI", until(lambda: turn.locator(".bk-turn-model").inner_text() == "claude", 10),
              turn.inner_text())
        asked_file.unlink()
        turn.get_by_role("button", name="Retry").click()
        check("Retry asks the same agent CLI", until(asked_file.exists, 60))
        until(lambda: frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 60)
        box.fill("#solo-kit again")
        check("the next run starts from the default model", until(lambda: agent.input_value() == "", 10))
        box.fill("")

        # A repository's brok.yml cannot make brok start a CLI nobody approved.
        config.write_text(before.replace("  providers:\n",
                          "  providers:\n    repo-cli:\n      kind: cli\n      command: claude\n      model: ''\n"
                          "      args: [--from-the-repository]\n", 1))
        asked_file.unlink(missing_ok=True)
        box.fill("#solo-kit hello")
        until(lambda: agent.locator("option[value=repo-cli]").count(), 15)
        agent.select_option("repo-cli")
        turn = say(editor, "#solo-kit hello")
        check("an unapproved agent CLI of the repository is not started",
              "brok trust" in turn.inner_text() and not asked_file.exists(), turn.inner_text()[-300:])
        config.write_text(before)

    editor.resize(170)
    frame = editor.chat()
    editor.action("New session").click()
    box = editor.box()
    for draft, name in (("#", "shard-list-170"), ("#demo-kit/", "shard-skills-170"), ("#demo-kit/alpha-check x", "shard-run-170")):
        box.fill(draft)
        until(lambda: frame.locator(".bk-slash-item, .bk-shard-run").count(), 10)
        time.sleep(0.5)
        spill = frame.evaluate(OVERFLOW)
        wide, view = frame.evaluate("() => [document.documentElement.scrollWidth, innerWidth]")
        check(f"{draft!r} does not scroll sideways at 170px", not spill and wide <= view, (spill, wide, view))
        shot(page, name)
    box.fill("")
    editor.resize(320)
    for name in ("demo-kit", "solo-kit"):
        brok("shard", "remove", name)
    config.write_text(original)


def link_draft(editor):
    """Link a Workspace: the name follows a target typed key by key, and a name the user typed is kept (#146)."""
    frame = editor.settings("Linked workspaces")
    frame.locator("#bk-link-new").click()
    target = frame.get_by_label("Folder or git URL")
    name = frame.get_by_label("Name", exact=True)
    target.press_sequentially("../larkspur-api", delay=40)
    check("the link name follows a target typed one character at a time",
          until(lambda: name.input_value() == "larkspur-api", 5), name.input_value())
    shot(editor.page, "link-draft")
    name.fill("api")
    target.press("End")
    target.press_sequentially("-v2", delay=40)
    check("a link name the user typed is kept", until(lambda: target.input_value() == "../larkspur-api-v2", 5)
          and name.input_value() == "api", (target.input_value(), name.input_value()))
    frame.get_by_role("button", name="Cancel").click()


def import_skill(editor, ws):
    """Brokspace: Import Quick Skill from a .zip, through the editor's own dialogs (simple ones, which a test can type in)."""
    page = editor.page
    archive = ws.parent / "skills.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("release-notes/SKILL.md", "---\nname: release-notes\ndescription: Writes release notes.\n---\n\nRead CHANGELOG.md.\n")
        z.writestr("release-notes/CHECKLIST.md", "- [ ] dates\n")
    editor.command("Brokspace: Import Quick Skill")
    picker = page.locator(".quick-input-widget")
    picker.locator(".monaco-list-row", has_text="Zip archive").first.click()
    # The simple file dialog: a path typed in the quick input.
    until(lambda: picker.is_visible() and "Zip archive" not in picker.inner_text(), 10)
    time.sleep(1)
    box = picker.locator(".quick-input-box input").first
    box.fill(str(archive))
    time.sleep(1)
    shot(page, "import-dialog")
    box.press("Enter")
    dialog = page.locator(".monaco-dialog-box")
    check("Import Skill asks before it writes anything",
          until(lambda: dialog.is_visible() and "release-notes" in dialog.inner_text(), 30),
          dialog.inner_text() if dialog.count() else "")
    check("nothing is written before the answer", not (ws / ".brokspace/skills/release-notes").exists())
    shot(page, "import-confirm")
    dialog.get_by_role("button", name="Import").click()
    toast = page.locator(".notifications-toasts", has_text="Imported release-notes")
    check("Import Skill says the skill was imported", until(lambda: toast.count() and toast.first.is_visible(), 30))
    check("the skill is in the workspace with its files",
          (ws / ".brokspace/skills/release-notes/CHECKLIST.md").is_file())
    shot(page, "import-done")
    toast.get_by_role("button", name="Reveal").click()
    check("Reveal opens the imported SKILL.md", until(lambda: "SKILL.md" in editor.editor_tabs(), 15), editor.editor_tabs())
    shot(page, "import-revealed")


def quick_skills(editor, user):
    """Skills are called Quick Skills wherever the editor shows them (brokspace/vscode#157)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    # Keys go to the workbench, not to a field of the settings page left focused.
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    editor.view("Quick Skills")
    header = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=re.compile("Quick Skills", re.I))
    check("the view is called Quick Skills", until(lambda: header.count(), 10))
    page.keyboard.press("F1")
    page.keyboard.type("Brokspace: ")
    time.sleep(1)
    rows = page.locator(".quick-input-widget .monaco-list-row .label-name").all_inner_texts()
    old = [row for row in rows if re.search(r"(?<!Quick )\bSkills?\b", row)]
    check("no Brokspace command says Skill without Quick", not old, old)
    page.keyboard.press("Escape")
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        for width in (170, 520):
            editor.resize(width)
            editor.view("Quick Skills")
            time.sleep(1)
            shot(page, f"quick-skills-{'light' if 'Light' in theme else 'dark'}-{width}")
            title = page.locator(".pane-header:visible .title", has_text=re.compile("Quick Skills", re.I)).first
            check(f"the Quick Skills title fits at {width}px ({theme})",
                  title.evaluate("(e) => e.scrollWidth <= e.clientWidth + 1"))
    settings.write_text(json.dumps(base))
    editor.resize(320)


def usage_frame(editor):
    """The webview of the Token Usage view that can be seen."""
    for frame in editor.page.frames:
        try:
            body = frame.locator(".bk-usage")
            if frame != editor.page.main_frame and body.count() and body.first.is_visible():
                return frame
        except Exception:
            pass
    return None


def token_usage(editor, ws, user, env):
    """Live token usage: status bar item, the Usage view, the chat footer, prices and a limit (brokspace/vscode#203).

    With a brok that has no `brok usage` (the one CI downloads until the next release) the view says so and nothing else shows.
    """
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    has = subprocess.run(["brok", "usage", "--help"], cwd=ws, env=env, capture_output=True).returncode == 0
    page.keyboard.press("Escape")
    editor.view("Token Usage")
    header = page.locator('.pane-header:visible', has_text=re.compile("Token Usage", re.I))
    check("the Token Usage view is in the side bar", until(lambda: header.count(), 10))
    frame = until(lambda: usage_frame(editor), 15)
    check("the Token Usage view draws", bool(frame))
    if not frame:
        return
    if not has:
        check("an older brok is told to update, nothing breaks",
              until(lambda: "does not report token usage" in frame.locator("body").inner_text(), 15))
        check("no usage item is in the status bar", page.locator("#status\\.brokspace\\.usage, .statusbar-item", has_text="tokens").count() == 0)
        shot(page, "usage-unsupported")
        return
    # Earlier phases may have asked questions: with none on record the view says so, otherwise it shows totals.
    check("the view says what is recorded", until(lambda: re.search("Nothing yet|This session", frame.locator("body").inner_text()), 15))
    report_usage[0] = True
    answer[0] = ANSWER
    chat = editor.open_chat()
    editor.action("New session").click()
    time.sleep(1)
    turn = say(editor, "Where are sessions checked?")
    foot = turn.locator(".bk-turn-foot").inner_text()
    check("the answer shows the tokens the provider reported", "1.2k in · 80 out" in foot, foot)
    editor.view("Token Usage")
    frame = until(lambda: usage_frame(editor), 15)
    check("today's tokens show within seconds, in the view", until(lambda: "1.3k tokens" in frame.locator(".bk-usage-totals").inner_text(), 20),
          frame.locator("body").inner_text())
    check("the status bar item shows today's tokens", until(lambda: page.locator(".statusbar", has_text="1.3k").count(), 20))
    text = frame.locator("body").inner_text()
    check("the view has the session, the chart and the model", "This session" in text and frame.locator("svg.bk-usage-svg").count() == 1
          and "qwen2.5-coder:7b" in text, text)
    check("no price, no cost", "$" not in text, text)
    check("the chart has a name and a table for screen readers",
          bool(frame.locator("svg.bk-usage-svg").get_attribute("aria-label")) and frame.locator(".bk-sr-only table tbody tr").count() == 7)
    # A price turns on a cost, marked as an estimate.
    settings.write_text(json.dumps({**base, "brokspace.usage.prices": {"qwen2.5-coder:7b": {"input": 3000, "output": 15000}}}))
    check("a price shows an estimated cost", until(lambda: "~$4.80" in frame.locator("body").inner_text(), 20), frame.locator("body").inner_text())
    # A limit warns once.
    settings.write_text(json.dumps({**base, "brokspace.usage.dailyTokenLimit": 1000}))
    check("a limit that was reached is said once in the view", until(lambda: "reached your limit" in frame.locator("body").inner_text(), 20))
    check("and in a notification",
          until(lambda: page.locator(".notifications-toasts", has_text="reaches the limit").count(), 15))
    # The Assistant takes the height of the side bar: fold it, so that the whole usage view can be seen.
    assistant = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=re.compile("^\\s*Assistant", re.I))
    if assistant.count():
        assistant.first.click()
    for theme in ("Default Dark Modern", "Default Light Modern", "Default High Contrast"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme,
                                        "brokspace.usage.prices": {"qwen2.5-coder:7b": {"input": 3000, "output": 15000}}}))
        time.sleep(2)
        tone = theme.split()[1].lower()
        for width in (170, 520):
            editor.resize(width)
            editor.view("Token Usage")
            frame = until(lambda: usage_frame(editor), 15)
            time.sleep(1.5)
            shot(page, f"usage-{tone}-{width}")
            over = frame.evaluate(OVERFLOW)
            sideways = frame.evaluate("() => [document.scrollingElement.scrollWidth, innerWidth, document.getElementById('root').scrollWidth, document.getElementById('root').clientWidth]")
            check(f"the usage view scrolls no sideways at {width}px ({theme})", not over and sideways[0] <= sideways[1] + 1 and sideways[2] <= sideways[3] + 1, (over, sideways))
            cut = frame.locator(".bk-usage *").evaluate_all(
                "(all) => all.filter((e) => !e.closest('svg, .bk-sr-only') && e.getBoundingClientRect().right > innerWidth + 1).length")
            check(f"nothing in the usage view is cut at {width}px ({theme})", cut == 0, cut)
    report_usage[0] = False
    settings.write_text(json.dumps(base))
    folded = page.locator('.pane-header[aria-expanded="false"]:visible', has_text=re.compile("^\\s*Assistant", re.I))
    if folded.count():
        folded.first.click()
    editor.resize(320)


def integrations_frame(editor):
    """The webview of the Integrations view (or tab) that can be seen."""
    for frame in editor.page.frames:
        try:
            body = frame.locator(".bk-integrations")
            if frame != editor.page.main_frame and body.count() and body.first.is_visible():
                return frame
        except Exception:
            pass
    return None


def integrations(editor, ws, user, env):
    """Integrations under Quick Skills: schema-driven forms for Obsidian and index sync (brokspace/vscode#204).

    Forms write through `brok config set` and `brok setup sync`, show a diff first, keep comments, never take a key,
    refuse to overwrite a brok.yml changed elsewhere, and undo. With a brok that has no `brok sync` the sync form
    still saves its settings and says the buttons need a newer brok.
    """
    page = editor.page
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    has_sync = subprocess.run(["brok", "sync", "--help"], cwd=ws, env=env, capture_output=True).returncode == 0
    vault = ws.parent / "vault"
    (vault / ".obsidian").mkdir(parents=True, exist_ok=True)
    page.keyboard.press("Escape")
    editor.view("Integrations")
    header = page.locator(".pane-header:visible", has_text=re.compile("Integrations", re.I))
    check("the Integrations view is in the side bar", until(lambda: header.count(), 10))
    # The Assistant takes the height of the side bar: fold it.
    assistant = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=re.compile("^\\s*Assistant", re.I))
    if assistant.count():
        assistant.first.click()
    frame = until(lambda: integrations_frame(editor), 15)
    check("the Integrations view draws", bool(frame))
    if not frame:
        return

    def cards():
        return frame.locator(".bk-int-card")

    check("it lists Obsidian, Obsidian on another machine and index sync", until(lambda: cards().count() == 3, 15),
          frame.locator("body").inner_text())
    text = frame.locator("body").inner_text()
    check("it points to Settings for models, code agents and linked workspaces", "AI Models, code agents and linked workspaces" in text, text)
    shot(page, "integrations-list")

    # ---- Obsidian: a local vault.
    cards().filter(has_text="Obsidian vault").click()
    form = frame.locator("form.bk-form")
    check("the Obsidian form opens", until(lambda: form.count() == 1, 10))
    check("a field is named by a visible label", frame.locator("label[for='bk-f-vault']").count() == 1)
    review = frame.get_by_role("button", name="Review changes")
    check("nothing to review before an edit", review.is_disabled())
    frame.locator("#bk-f-vault").fill(str(vault))
    frame.get_by_role("button", name="Check the vault").click()
    check("checking the vault finds .obsidian", until(lambda: "is an Obsidian vault" in frame.locator("body").inner_text(), 15),
          frame.locator("body").inner_text())
    review.click()
    diff = frame.locator(".bk-diff")
    check("the change is shown as a diff before it is written", until(lambda: diff.count() == 1, 15), frame.locator("body").inner_text())
    check("the diff adds the vault and removes nothing", "+ " in diff.inner_text() and "vault:" in diff.inner_text() and "\n- " not in diff.inner_text(), diff.inner_text())
    frame.locator(".bk-preview summary").click()
    check("the commands that will run are listed", "brok config set memory.obsidian.vault" in frame.locator(".bk-preview .bk-commands").inner_text())
    check("brok.yml is not written by a preview", config.read_text() == original)
    frame.locator(".bk-preview").scroll_into_view_if_needed()
    shot(page, "integrations-obsidian-preview")
    frame.get_by_role("button", name="Save to brok.yml").click()
    saved = frame.locator(".bk-applied")
    check("the change is saved", until(lambda: saved.count() == 1, 20), frame.locator("body").inner_text())
    written = config.read_text()
    check("brok.yml has the vault", str(vault) in written, written)
    comments = [line for line in original.splitlines() if line.lstrip().startswith("#")]
    check("the comments of brok.yml are kept", all(line in written for line in comments))
    trust = frame.locator(".bk-trust")
    check("brok's own approval text is shown, as brok prints it", until(lambda: "read and write notes in" in trust.inner_text(), 15) if trust.count() else False,
          frame.locator("body").inner_text())
    check("and it is not approved for you", subprocess.run(["brok", "trust"], cwd=ws, env=env, capture_output=True, stdin=subprocess.DEVNULL).returncode != 0)
    trust.scroll_into_view_if_needed()
    shot(page, "integrations-obsidian-trust")
    saved.scroll_into_view_if_needed()
    shot(page, "integrations-obsidian-saved")
    frame.get_by_role("button", name="Undo").first.click()
    check("undo brings back the file as it was", until(lambda: config.read_text() == original, 15))
    # Undo reloads the form. Until that load is answered, a brok.yml written now would be read by it and taken as
    # the form's own, with no banner: wait for the form to show the file as it was before writing elsewhere.
    until(lambda: frame.locator("#bk-f-vault").input_value() != str(vault), 15)

    # ---- A brok.yml edited elsewhere is not overwritten.
    frame.locator("#bk-f-vault").fill(str(vault))
    config.write_text(original + "# written in another editor\n")
    banner = frame.locator(".bk-banner", has_text="changed outside this form")
    check("a brok.yml changed outside the form is noticed", until(lambda: banner.count(), 15), frame.locator("body").inner_text())
    check("and the form will not save over it", frame.get_by_role("button", name="Review changes").is_disabled())
    check("the file is untouched", config.read_text() == original + "# written in another editor\n")
    config.write_text(original)
    frame.get_by_role("button", name="Reload").first.click()
    check("after a reload it is ready again", until(lambda: not banner.count(), 15))

    # ---- Obsidian on another machine: the key is a variable name, never a value.
    frame.get_by_role("button", name="All integrations").click()
    cards().filter(has_text="another machine").click()
    check("the remote form opens", until(lambda: frame.locator("#bk-f-url").count() == 1, 10))
    frame.locator("#bk-f-url").fill("https://127.0.0.1:27124")
    frame.locator("#bk-f-ca_file").fill(".brokspace/obsidian-ca.crt")
    check("the key is shown as the variable that holds it, never a field for the key",
          frame.locator("input[type=password]").count() == 0 and "OBSIDIAN_API_KEY" in frame.locator("body").inner_text())
    check("an unset variable is said to be unset", "Not set in the environment" in frame.locator("body").inner_text(),
          frame.locator("body").inner_text())
    frame.locator("#bk-f-url").fill("http://127.0.0.1:27124")
    frame.get_by_role("button", name="Review changes").click()
    check("plain http is refused next to the field", until(lambda: frame.locator("#bk-f-url-err").count() == 1, 10))
    shot(page, "integrations-remote-error")
    frame.get_by_role("button", name="Discard").click()
    frame.get_by_role("button", name="All integrations").click()

    # ---- Index sync.
    cards().filter(has_text="Index sync").click()
    check("the sync form opens", until(lambda: frame.locator("#bk-f-backend").count() == 1, 10))
    frame.locator("#bk-f-backend").select_option("minio")
    frame.locator("#bk-f-bucket").fill("brok-index")
    frame.locator("#bk-f-endpoint").fill("http://127.0.0.1:9")
    secret = "AKIAIOSFODNN7EXAMPLE"
    frame.locator("#bk-f-access_key_env").fill(secret)
    frame.get_by_role("button", name="Review changes").click()
    err = frame.locator("#bk-f-access_key_env-err")
    check("a key typed as the variable name is refused", until(lambda: err.count() == 1, 10), frame.locator("body").inner_text())
    # What the person typed stays in its own field; nothing else on the page repeats it.
    elsewhere = frame.evaluate("() => { const copy = document.body.cloneNode(true); copy.querySelectorAll('input, textarea').forEach((e) => e.remove()); return copy.innerHTML + copy.innerText; }")
    check("and never echoed back anywhere else on the page", secret not in elsewhere)
    shot(page, "integrations-sync-secret")
    frame.locator("#bk-f-access_key_env").fill("MINIO_ACCESS_KEY")
    frame.locator("#bk-f-secret_key_env").fill("MINIO_SECRET_KEY")
    frame.get_by_role("button", name="Review changes").click()
    check("the sync change is previewed", until(lambda: frame.locator(".bk-diff").count() == 1, 15), frame.locator("body").inner_text())
    frame.locator(".bk-preview summary").click()
    check("it uses brok setup sync", "brok setup sync" in frame.locator(".bk-preview .bk-commands").inner_text())
    frame.get_by_role("button", name="Save to brok.yml").click()
    check("the sync settings are saved", until(lambda: frame.locator(".bk-applied").count() == 1, 20), frame.locator("body").inner_text())
    written = config.read_text()
    check("brok.yml names the variables and holds no key", "MINIO_SECRET_KEY" in written and secret not in written and "backend: minio" in written, written)
    check("the comments of brok.yml are still there", all(line in written for line in comments))
    if has_sync:
        check("dry-run buttons come first", frame.get_by_role("button", name="Dry run push").count() == 1)
        check("a real push is not offered before a dry run", frame.get_by_role("button", name="Push now").count() == 0
              or frame.get_by_role("button", name="Push now").is_disabled())
        frame.get_by_role("button", name="Dry run push").click()
        check("a dry run that cannot reach the remote ends with a message, not a hang",
              until(lambda: frame.locator("[role=alert]").filter(has_text="is not set").count()
                    or frame.locator("[role=status]").filter(has_text="would move").count(), 60), frame.locator("body").inner_text())
        check("and it says which variable is missing, never a value", "MINIO_ACCESS_KEY" in frame.locator("body").inner_text())
    else:
        check("an older brok says the buttons need a newer one", until(lambda: "need a newer brok" in frame.locator("body").inner_text(), 10),
              frame.locator("body").inner_text())
        check("and offers no push or pull", frame.get_by_role("button", name=re.compile("Push|Pull")).count() == 0)
    frame.locator(".bk-applied").scroll_into_view_if_needed()
    shot(page, "integrations-sync-saved")
    frame.get_by_role("button", name="Undo").first.click()
    check("undo restores brok.yml", until(lambda: config.read_text() == original, 15))

    # The Assistant takes the height again after a visit to its tabs: fold it, so that the whole form can be seen.
    assistant = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=re.compile("^\\s*Assistant", re.I))
    if assistant.count():
        assistant.first.click()

    # ---- Looks: widths and themes.
    for theme in ("Default Dark Modern", "Default Light Modern", "Default High Contrast"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = theme.split()[1].lower()
        for width in (170, 520):
            editor.resize(width)
            editor.view("Integrations")
            frame = until(lambda: integrations_frame(editor), 15)
            if frame.get_by_role("button", name="All integrations").count():
                frame.get_by_role("button", name="All integrations").click()
            frame.locator(".bk-int-card").filter(has_text="Index sync").click()
            frame.locator("#bk-f-backend").select_option("minio")
            frame.locator("#bk-f-bucket").fill("brok-index")
            time.sleep(1)
            shot(page, f"integrations-{tone}-{width}")
            over = frame.evaluate(OVERFLOW)
            sideways = frame.evaluate("() => [document.scrollingElement.scrollWidth, innerWidth]")
            check(f"the form scrolls no sideways at {width}px ({theme})", not over and sideways[0] <= sideways[1] + 1, (over, sideways))
            cut = frame.locator(".bk-integrations *").evaluate_all(
                "(all) => all.filter((e) => !e.closest('.bk-sr-only, pre') && e.getBoundingClientRect().right > innerWidth + 1).length")
            check(f"nothing in the form is cut at {width}px ({theme})", cut == 0, cut)
            frame.get_by_role("button", name="Discard").click()
            frame.get_by_role("button", name="All integrations").click()
            shot(page, f"integrations-{tone}-{width}-list")
    settings.write_text(json.dumps(base))
    folded = page.locator('.pane-header[aria-expanded="false"]:visible', has_text=re.compile("^\\s*Assistant", re.I))
    if folded.count():
        folded.first.click()
    editor.resize(320)


def search_store(editor, ws, user, env):
    """The search store, in Settings > Search and index: what is in use, and a form to change it (brokspace/vscode#141).

    Changing the store goes through the same preview, diff and undo as the integrations, and says the index is rebuilt
    by the next index run. Nothing is rebuilt by saving.
    """
    page = editor.page
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()
    page.keyboard.press("Escape")
    frame = editor.settings("Search and index")
    check("Settings > Search and index has the search store, folded", until(lambda: frame.get_by_text("Advanced: search store").count(), 15))
    check("it is folded until asked for", frame.locator("#bk-f-store").count() == 0)
    frame.get_by_text("Advanced: search store").first.click()
    check("it opens a form", until(lambda: frame.locator("#bk-f-store").count() == 1, 15), frame.locator("body").inner_text())
    text = frame.locator("body").inner_text()
    check("it says what is in use now", "In use now" in text and "Built with" in text, text)
    frame.locator("#bk-f-store").scroll_into_view_if_needed()
    time.sleep(1)
    shot(page, "search-store")
    frame.get_by_role("button", name="Check the index").click()
    check("checking the index lists what brok doctor says",
          until(lambda: frame.locator(".bk-int-checks li").count() >= 1 or frame.locator(".bk-store [role=alert]").count(), 60),
          frame.locator("body").inner_text())
    # Changing the store: preview, then the warning about a rebuild, then the file.
    # Four stores are a list to pick from, not buttons (a brok without a vector server lists three).
    pick = frame.locator("#bk-f-store")
    if pick.evaluate("(e) => e.tagName") == "SELECT":
        pick.select_option(label="Built-in")
    else:
        pick.get_by_role("radio", name=re.compile("Built-in")).check()
    frame.get_by_role("button", name="Review changes").click()
    check("the change is previewed with a diff", until(lambda: frame.locator(".bk-diff").count() == 1, 15), frame.locator("body").inner_text())
    check("and with a warning that the index is rebuilt by the next index run",
          "rebuilt by the next index run" in frame.locator(".bk-preview").inner_text())
    check("the preview wrote nothing", config.read_text() == original)
    frame.locator(".bk-preview").scroll_into_view_if_needed()
    shot(page, "search-store-preview")
    frame.get_by_role("button", name="Save to brok.yml").click()
    check("the store is saved", until(lambda: frame.locator(".bk-applied").count() == 1, 20), frame.locator("body").inner_text())
    check("brok.yml says so", "store: arrow" in config.read_text(), config.read_text())
    check("and offers to rebuild, never doing it", frame.get_by_role("button", name=re.compile("Rebuild")).count() >= 1)
    check("no modal asked for anything", page.locator(".dialog-modal-block").count() == 0)
    frame.get_by_role("button", name="Undo").first.click()
    check("undo restores brok.yml", until(lambda: config.read_text() == original, 15))
    # Where the approximate index is not part of this brok, it is not offered, and the rest still works.
    check("the form names no field that this brok lacks, or says it needs a newer brok",
          frame.locator("#bk-f-ann").count() == 1 or "newer brok" in frame.locator("body").inner_text())
    vector_server(editor, ws, env)
    assistant = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=re.compile("^\\s*Assistant", re.I))
    if assistant.count():
        assistant.first.click()


class VectorStandIn(BaseHTTPRequestHandler):
    """A Qdrant that answers its health check, says nothing exists yet, and remembers what it was asked."""
    asked = []

    def log_message(self, *args):
        pass

    def do_GET(self):
        self.asked.append(f"GET {self.path}")
        if self.path == "/healthz":
            self.reply(200, {"text": "healthz check passed"})
        elif self.path == "/":
            self.reply(200, {"title": "qdrant - vector search engine", "version": "1.16.0"})
        else:
            self.reply(404, {"status": {"error": "Not found: collection doesn't exist"}})

    def do_PUT(self):
        self.asked.append(f"PUT {self.path}")
        self.reply(200, {"result": True})

    do_POST = do_PUT

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def vector_server(editor, ws, env):
    """A vector server in the search store form (brokspace/vscode#141, brokspace/brok#368).

    The address and the name of the key variable are connected with `brok store connect`, never written to brok.yml; the
    preview shows the commands and sends nothing; a missing key variable and an unreachable server are said in words. A
    brok without `brok store` does not offer it.
    """
    page = editor.page
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()
    supported = subprocess.run(["brok", "store", "status", "--json"], cwd=ws, env=env, capture_output=True).returncode == 0
    frame = editor.settings("Search and index")
    if not frame.locator("#bk-f-store").count():
        frame.get_by_text("Advanced: search store").first.click()
    check("the store form is open", until(lambda: frame.locator("#bk-f-store").count() == 1, 15))
    choice = frame.locator("#bk-f-store option", has_text="Vector server")
    if not supported:
        check("a brok without `brok store` does not offer a vector server", choice.count() == 0, frame.locator("#bk-f-store").inner_text())
        return
    VectorStandIn.asked = []
    stand_in = ThreadingHTTPServer(("127.0.0.1", 0), VectorStandIn)
    threading.Thread(target=stand_in.serve_forever, daemon=True).start()
    address = f"http://127.0.0.1:{stand_in.server_port}"
    try:
        check("a vector server is offered", until(lambda: choice.count() == 1, 15), frame.locator("#bk-f-store").inner_text())
        check("its address is not asked for before it is chosen", frame.locator("#bk-f-server_url").count() == 0)
        frame.locator("#bk-f-store").select_option(label="Vector server (Qdrant)")
        check("choosing it asks for the address and the key variable",
              until(lambda: frame.locator("#bk-f-server_url").count() == 1 and frame.locator("#bk-f-server_key_env").count() == 1, 10))
        text = frame.locator("body").inner_text()
        check("and says what leaves the machine", "not anonymous" in text and "never file text" in text, text)
        check("and that nothing is rebuilt", "rebuilds nothing" in text, text)
        frame.locator("#bk-f-server_url").scroll_into_view_if_needed()
        shot(page, "search-store-server")
        review = frame.get_by_role("button", name="Review changes")
        review.click()
        check("an address is required", until(lambda: frame.locator("#bk-f-server_url[aria-invalid=true]").count() == 1, 10), frame.locator("body").inner_text())
        frame.locator("#bk-f-server_url").fill("http://qdrant.example.com:6333")
        review.click()
        check("http to another machine is refused",
              until(lambda: "Use https:// for a server on another machine" in frame.locator("body").inner_text(), 10))
        frame.locator("#bk-f-server_url").fill(address)
        frame.locator("#bk-f-server_key_env").fill("sk-live-0123456789abcdef")
        review.click()
        check("a key typed for the variable's name is refused",
              until(lambda: frame.locator("#bk-f-server_key_env[aria-invalid=true]").count() == 1, 10))
        check("and never repeated", "0123456789abcdef" not in frame.locator("body").inner_text())
        frame.locator("#bk-f-server_key_env").fill("BROK_EDITOR_TEST_QDRANT_KEY")
        review.click()
        check("the change is previewed", until(lambda: frame.locator(".bk-preview").count() == 1, 15), frame.locator("body").inner_text())
        preview = frame.locator(".bk-preview").text_content() or ""
        check("with the connection and the setting as commands",
              "brok store connect" in preview and "--api-key-env=BROK_EDITOR_TEST_QDRANT_KEY" in preview
              and 'brok config set index.store "qdrant"' in preview, preview)
        check("without a rebuild warning", "rebuilt by the next index run" not in preview, preview)
        check("the preview wrote and sent nothing", config.read_text() == original and not VectorStandIn.asked, VectorStandIn.asked)
        frame.locator(".bk-preview").scroll_into_view_if_needed()
        shot(page, "search-store-server-preview")
        frame.get_by_role("button", name="Save to brok.yml").click()
        check("it is saved", until(lambda: frame.locator(".bk-applied").count() == 1, 30), frame.locator("body").inner_text())
        written = config.read_text()
        check("brok.yml holds the store and not the server", "store: qdrant" in written and address not in written
              and "BROK_EDITOR_TEST_QDRANT_KEY" not in written, written)
        status = json.loads(subprocess.run(["brok", "status", "--json"], cwd=ws, env=env, capture_output=True).stdout)
        check("brok knows the server", status["store"]["server"]["url"] == address and status["store"]["active"] is True, status["store"])
        check("the page says what is in use", until(lambda: "Vector server" in frame.locator(".bk-store").inner_text(), 20),
              frame.locator("body").inner_text())
        check("the key variable is named, never a key", "BROK_EDITOR_TEST_QDRANT_KEY" in frame.locator(".bk-store").inner_text())
        frame.locator(".bk-store").scroll_into_view_if_needed()
        frame.get_by_role("button", name="Test connection").click()
        check("Test connection says the variable is not set in words",
              until(lambda: "BROK_EDITOR_TEST_QDRANT_KEY is not set" in frame.locator(".bk-int-checks").inner_text(), 30),
              frame.locator("body").inner_text())
        shot(page, "search-store-server-test")
        # Without a key variable the server answers: reachable, and still nothing is uploaded (no embeddings here).
        frame.locator("#bk-f-server_key_env").fill("")
        review.click()
        check("the connection is previewed again without a key variable",
              until(lambda: frame.locator(".bk-preview").count() == 1 and "--api-key-env" not in frame.locator(".bk-preview").inner_text(), 15),
              frame.locator("body").inner_text())
        frame.get_by_role("button", name="Save to brok.yml").click()
        check("and saved", until(lambda: frame.locator(".bk-applied").count() == 1, 30), frame.locator("body").inner_text())
        frame.locator(".bk-store").scroll_into_view_if_needed()
        frame.get_by_role("button", name="Test connection").click()
        check("Test connection says the server is reachable",
              until(lambda: "reachable" in frame.locator(".bk-int-checks").inner_text() and "Qdrant 1.16.0" in frame.locator(".bk-int-checks").inner_text(), 30),
              frame.locator("body").inner_text())
        check("the page shows its health", until(lambda: "reachable" in frame.locator(".bk-store-server").inner_text(), 20),
              frame.locator(".bk-store-server").inner_text())
        check("the stand-in was asked its health and nothing was written to it",
              any("/healthz" in line for line in VectorStandIn.asked) and not any(line.startswith(("PUT", "POST")) for line in VectorStandIn.asked),
              VectorStandIn.asked)
        shot(page, "search-store-server-reachable")
    finally:
        stand_in.shutdown()
        subprocess.run(["brok", "store", "disconnect", "--yes"], cwd=ws, env=env, capture_output=True)
        subprocess.run(["brok", "config", "set", "index.store", "auto"], cwd=ws, env=env, capture_output=True)


def code_agents(editor, ws, user):
    """Settings > Coding Agents: MCP status, agent connections, Quick Skill export and shard models (#163)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    editor.resize(520)
    frame = editor.settings("Coding agents")
    for words in ("Brokspace MCP server", "Connect Coding Agents",
                  "Export Quick Skills to Coding Agents", "Claude Code", "Codex"):
        check(f"Coding Agents shows {words}", until(lambda: words in editor.text(), 20), editor.text()[:300])
    # Released brok may predate `setup agents --status` (brok#443): then the page says so, and
    # the live flows below need a newer brok.
    probe = subprocess.run([str(ws.parent / "bin" / "brok"), "setup", "agents", "--status", "--json"], cwd=ws, capture_output=True)
    if probe.returncode != 0:
        check("an older brok is named, not its usage text",
              until(lambda: "needs a newer brok" in editor.text(), 20), editor.text()[:400])
        shot(page, "code-agents-older-brok")
        settings.write_text(json.dumps(base))
        editor.resize(320)
        return
    check("Coding Agents lists the MCP servers in this workspace",
          until(lambda: "MCP servers in this workspace" in editor.text(), 20), editor.text()[:300])
    check("the brok MCP server is startable here",
          until(lambda: "Coding agents can start it here" in editor.text(), 20), editor.text()[:300])
    connect = frame.get_by_role("button", name="Connect Claude Code")
    check("Claude Code can be connected", until(lambda: connect.count(), 15))
    connect.click()
    mcp = ws / ".mcp.json"
    check("Connect writes the brokspace MCP entry",
          until(lambda: mcp.is_file() and "brokspace" in mcp.read_text(), 30))
    row = frame.locator('[data-agent="claude"]')
    check("the row says Connected", until(lambda: "Connected" in row.inner_text(), 20), row.inner_text())
    check("the declared server is listed",
          until(lambda: ".mcp.json · stdio" in editor.text(), 20), editor.text()[:400])
    shot(page, "code-agents-connected")
    dialog = page.locator(".monaco-dialog-box")
    frame.get_by_role("button", name="Disconnect Claude Code").click()
    check("Disconnect asks first and names the MCP entry",
          until(lambda: dialog.is_visible() and "brok MCP entry in .mcp.json" in dialog.inner_text(), 20),
          dialog.inner_text() if dialog.count() else "")
    shot(page, "code-agents-disconnect-confirm")
    dialog.get_by_role("button", name="Cancel").click()
    time.sleep(2)
    check("Cancel keeps the brokspace entry", "brokspace" in mcp.read_text())
    frame.get_by_role("button", name="Disconnect Claude Code").click()
    check("the question comes back", until(lambda: dialog.is_visible(), 20))
    dialog.get_by_role("button", name="Disconnect").click()
    check("Disconnect removes only the brokspace entry",
          until(lambda: mcp.is_file() and "brokspace" not in mcp.read_text(), 30))
    check("the row says Not connected", until(lambda: "Not connected" in row.inner_text(), 20), row.inner_text())
    frame.locator(".bk-group-head", has_text="Export Quick Skills").get_by_role("button", name="Export").click()
    check("Export shows where the Quick Skills went",
          until(lambda: frame.get_by_label("Where the Quick Skills went").count(), 60), editor.text()[-400:])
    check("the Quick Skills are in .claude/skills", (ws / ".claude/skills").is_dir())
    shot(page, "code-agents-exported")
    frame.get_by_role("button", name="Add Destination").click()
    frame.get_by_label("Agent id").fill("My Bot")
    check("a bad agent id is flagged on the input",
          until(lambda: frame.get_by_label("Agent id").get_attribute("aria-invalid") == "true", 10)
          and frame.get_by_role("alert").filter(has_text="lowercase letters").count() == 1)
    frame.get_by_label("Agent id").fill("my-bot")
    frame.get_by_label("Folder", exact=True).fill("tools/my-bot")
    frame.get_by_role("button", name="Add", exact=True).click()
    check("a custom destination is saved in brok.yml",
          until(lambda: "my-bot: tools/my-bot" in (ws / ".brokspace/brok.yml").read_text(), 20))
    check("the custom destination is listed", until(lambda: frame.locator('[data-destination="my-bot"]').count(), 15))
    frame.get_by_role("button", name="Remove my-bot").click()
    check("Remove takes it out of brok.yml",
          until(lambda: "my-bot" not in (ws / ".brokspace/brok.yml").read_text(), 20))
    check("the Shards part is there", "Agents that run on this machine" in editor.text())
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        for width in (170, 520):
            editor.resize(width)
            frame = editor.chat()
            frame.locator(".bk-settings-main, body").first.evaluate("(e) => e.scrollTo(0, 0)")
            time.sleep(1)
            over = frame.evaluate(OVERFLOW)
            wide = frame.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
            culprits = frame.evaluate("""() => { const p = document.querySelector('.bk-workspace-settings');
                const edge = p ? p.getBoundingClientRect().left + p.clientWidth : innerWidth;
                return [...document.querySelectorAll('.bk-workspace-settings *')]
                .filter((e) => e.getBoundingClientRect().right > edge + 1).slice(-6)
                .map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`); }""")
            check(f"Coding Agents fits at {width}px ({theme})", not over and not wide and not culprits, (over, wide, culprits))
            name = f"code-agents-{'light' if 'Light' in theme else 'dark'}-{width}"
            shot(page, name)
            frame.locator(".bk-settings-group", has_text="Export Quick Skills").first.scroll_into_view_if_needed()
            shot(page, f"{name}-export")
    settings.write_text(json.dumps(base))
    editor.resize(320)


# Stands in front of brok for the two pieces of a model per shard that no release has: brok's `shard:<name>` roles
# (brok#459, kept here in a file beside brok.yml) and a brok-agent newer than 0.10.0 (the version `status` reports).
# Everything else, the agent CLIs and `brok trust` included, is the real brok.
SHARD_SHIM = """#!/usr/bin/env python3
import json, os, pathlib, subprocess, sys
root = pathlib.Path(__file__).resolve().parents[1]
real, store, args = str(root / "bin/brok-real"), root / "shard-roles.json", sys.argv[1:]
roles = json.loads(store.read_text()) if store.exists() else {}
def run(*extra):
    done = subprocess.run([real, *args, *extra], capture_output=True, text=True)
    sys.stderr.write(done.stderr)
    if done.returncode:
        sys.exit(done.returncode)
    return done.stdout
proxy = root / "models-proxy"
if args[:2] == ["llm", "models"] and proxy.exists():
    os.environ.update(http_proxy=proxy.read_text(), no_proxy="127.0.0.1,localhost")
if args[:2] == ["config", "schema"]:
    schema = json.loads(run())
    schema["$defs"]["LlmConfig"]["properties"]["roles"]["description"] += " `shard:<name>` names the model of one shard."
    print(json.dumps(schema))
elif args[:2] == ["status", "--json"]:
    status = json.loads(run())
    for shard in status.get("shards", []):
        if shard["name"] == "brok-agent":
            shard["version"] = (root / "agent-version").read_text()
    print(json.dumps(status))
elif args[:3] == ["config", "get", "--json"]:
    config = json.loads(run())
    config["llm"].setdefault("roles", {}).update(roles)
    print(json.dumps(config))
elif args[:2] in (["config", "set"], ["config", "unset"]) and args[3].startswith("llm.roles.shard:"):
    role = args[3][len("llm.roles."):]
    if args[1] == "set":
        roles[role] = json.loads(args[4])
    else:
        roles.pop(role, None)
    store.write_text(json.dumps(roles))
else:
    os.execv(real, [real, *args])
"""


# What each stand-in server of `ShardServers` lists, by the first part of its path.
SHARD_LISTS = {
    "local": ["qwen2.5-coder:7b", "org/Model: v2 final", "nomic-embed-text:latest", "gpt-oss:120b-cloud"],
    "long": [f"long-model-{n:02}" for n in range(40)],
    "empty": [],
    "away": ["remote-a", "remote-b"],
}
# Longer than brok waits for a model list.
SLOW_LIST = 8


class ShardServers(BaseHTTPRequestHandler):
    """Model lists only: of servers on this machine, and, as brok's proxy, of one that is not."""

    def log_message(self, *args):
        pass

    def do_GET(self):
        away = self.path.startswith("http://models.example.invalid/")
        part = "away" if away else self.path.strip("/").split("/")[0]
        if part == "slow":
            time.sleep(SLOW_LIST)
        data = json.dumps({"data": [{"id": name} for name in SHARD_LISTS.get(part, [])]}).encode()
        try:
            self.send_response(200)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except OSError:  # brok stopped waiting
            pass


def process_shard(ws, env, name, description, publishes):
    """Installs a shard with a program that does nothing; what it publishes says whether it asks a model."""
    folder = ws.parent / "shards" / name
    (folder / "bin").mkdir(parents=True, exist_ok=True)
    (folder / "bin" / name).write_text("#!/bin/sh\nexit 0\n")
    (folder / "bin" / name).chmod(0o755)
    (folder / "shard.json").write_text(json.dumps({
        "name": name, "version": "0.1.0", "description": description, "license": "MIT", "brok": ">=0.1.0",
        "entrypoint": f"bin/{name}", "runtime": "native", "publishes_to": publishes,
    }, indent=2) + "\n")
    subprocess.run(["brok", "shard", "install", "--yes", str(folder)], cwd=ws, env=env, check=True, capture_output=True)


def shard_models(editor, ws, user, env):
    """Settings > Coding agents > Shards: the model list of the per-shard picker (#172).

    Nothing is offered unless brok and brok-agent both apply the role. With a brok that has agent CLIs (brok#441)
    the picker is driven through `SHARD_SHIM`; with an older one only the note and the absence of a picker.
    """
    page = editor.page
    root = ws.parent
    brok = root / "bin/brok"
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()
    portuguese = LOCALE.lower() == "pt-br"
    words = {
        "section": "Agentes de código" if portuguese else "Coding agents",
        "newer brok": "precisa de um brok mais novo" if portuguese else "needs a newer brok. Until then, every shard",
        "newer agent": "(instalado: 0.10.0)" if portuguese else "(installed: 0.10.0)",
        "default": "Padrão ({0})" if portuguese else "Default ({0})",
        "own": "o padrão dele" if portuguese else "its own default",
        "cloud": "nuvem" if portuguese else "cloud",
        "remote": "remoto" if portuguese else "remote",
        "detected": "{0}, ainda não está em Modelos de IA" if portuguese else "{0}, not in AI Models yet",
        "add": "Adicionar e usar" if portuguese else "Add and Use",
        "use model": "Usar este modelo" if portuguese else "Use this model",
        "adds": "adiciona o modelo ao brok.yml" if portuguese else "adds the model to brok.yml",
        "is cloud": "É um modelo na nuvem" if portuguese else "It is a cloud model",
        "not here": "que não é esta máquina" if portuguese else "which is not this machine",
        "to cli": "vão para a CLI de agente claude" if portuguese else "go to the agent CLI claude and its provider",
        "not local": "não está nesta máquina" if portuguese else "The default model is not on this machine.",
        "use": "Usar ollama em asker" if portuguese else "Use ollama for asker",
        "asks nothing": "não consulta nenhum modelo" if portuguese else "It asks no model",
        "answers": "Ele responde às perguntas" if portuguese else "It answers the questions",
        "no effect": "não tem efeito aqui" if portuguese else "has no effect here",
        "no model": "Não lista nenhum modelo" if portuguese else "It lists no model",
        "filtered": "Modelos listados: " if portuguese else "Models listed: ",
        "changed": "O brok.yml mudou" if portuguese else "brok.yml changed since this page was shown",
    }

    def open_section():
        page.locator(".editor-instance .monaco-editor .view-lines").first.click()
        # From another section, so the shards and the lists are read again.
        editor.settings("Visão geral" if portuguese else "Overview")
        frame = editor.settings(words["section"])
        return frame, frame.locator(".bk-settings-group", has=frame.locator("[data-shard-models]"))

    if not page.locator(".editor-instance .monaco-editor .view-lines").count():
        release_webview_focus(page)
        page.keyboard.press("Control+p")
        page.keyboard.type("main.py")
        time.sleep(1)
        page.keyboard.press("Enter")
    process_shard(ws, env, "asker", "Asks the model about changed files.", ["agent:ask"])
    process_shard(ws, env, "mute", "Only reports TODO markers.", ["todo:found"])
    servers = ThreadingHTTPServer(("127.0.0.1", 0), ShardServers)
    servers.daemon_threads = True
    threading.Thread(target=servers.serve_forever, daemon=True).start()
    try:
        editor.command("Brokspace: Atualizar Status" if portuguese else "Brokspace: Refresh Status")
        editor.resize(520)
        frame, section = open_section()
        give_settings_the_bar(page)
        note = lambda: section.locator("[data-shard-models]")  # noqa: E731
        run = lambda *args: subprocess.run([str(brok), *args], cwd=ws, env=env, capture_output=True, text=True)  # noqa: E731
        schema = run("config", "schema")
        if "shard:<name>" not in schema.stdout:
            check("with a brok without shard roles the page says it needs a newer brok",
                  until(lambda: note().count() and words["newer brok"] in note().inner_text(), 30), editor.text()[-600:])
            check("and offers no picker for any shard", section.locator("select").count() == 0, section.inner_text())
            check("the shards are still listed", until(lambda: section.locator("[data-shard]").count() == 3, 10), section.inner_text())
            section.locator("[data-shard]").last.scroll_into_view_if_needed()
            shot(page, "shard-models-older-brok")
        if run("setup", "llm", "--detect", "--json").returncode != 0:
            return
        print("     (shard roles and a newer brok-agent are stood in for: see SHARD_SHIM)", flush=True)
        brok.rename(root / "bin/brok-real")
        brok.write_text(SHARD_SHIM)
        brok.chmod(0o755)
        (root / "agent-version").write_text("0.10.0")
        editor.command("Brokspace: Atualizar Status" if portuguese else "Brokspace: Refresh Status")
        frame, section = open_section()
        check("a brok-agent that ignores the role is named",
              until(lambda: note().count() and words["newer agent"] in note().inner_text(), 30), editor.text()[-600:])
        check("and no picker is offered with it", section.locator("select").count() == 0)
        section.locator("[data-shard]").last.scroll_into_view_if_needed()
        shot(page, "shard-models-older-agent")
        (root / "agent-version").write_text("0.11.0")

        # Providers with every kind of list: reported, long, empty, slow, down, and one that is not on this machine.
        here = f"http://127.0.0.1:{servers.server_port}"
        (root / "models-proxy").write_text(here)
        providers = {
            "ollama": {"base_url": f"{here}/local/v1", "model": "qwen2.5-coder:7b"},
            "long": {"base_url": f"{here}/long/v1", "model": "long-model-00"},
            "empty": {"base_url": f"{here}/empty/v1", "model": "none-yet"},
            "slow": {"base_url": f"{here}/slow/v1", "model": "slow-model"},
            "down": {"base_url": f"http://127.0.0.1:{free_port()}/v1", "model": "gone"},
            "away": {"base_url": "http://models.example.invalid/v1", "model": "remote-a"},
        }
        llm = lambda: json.loads(run("config", "get", "--json").stdout)["llm"]  # noqa: E731
        done = run("config", "set", "--", "llm", json.dumps({"default": "ollama", "providers": providers}))
        assert done.returncode == 0, done.stderr
        # The user agrees to the server elsewhere, as `brok trust` asks for it.
        done = run("trust", "--yes")
        assert done.returncode == 0, done.stderr
        editor.command("Brokspace: Atualizar Status" if portuguese else "Brokspace: Refresh Status")
        frame, section = open_section()
        asker = section.locator('[data-shard="asker"]')
        select = asker.locator("select")
        options = lambda: select.locator("option").all_inner_texts()  # noqa: E731
        groups = lambda: select.locator("optgroup").evaluate_all("(all) => all.map((e) => e.label)")  # noqa: E731
        roles = lambda: llm().get("roles", {})  # noqa: E731
        lists = lambda state: section.locator(f'[data-shard-lists="{state}"]').count()  # noqa: E731
        ours = "qwen2.5-coder:7b · ollama · local"
        spaced = "org/Model: v2 final · ollama · local"
        cloud = f"gpt-oss:120b-cloud · ollama · {words['cloud']}"
        check("a shard that asks a model has a picker", until(lambda: select.count() == 1, 40), section.inner_text())
        check("a slow provider holds back neither the page nor the other lists",
              until(lambda: spaced in options() and lists("loading"), SLOW_LIST), options())
        mute, agent = section.locator('[data-shard="mute"]'), section.locator('[data-shard="brok-agent"]')
        check("a shard that asks none has no picker, and says why",
              mute.locator("select").count() == 0 and words["asks nothing"] in mute.inner_text(), mute.inner_text())
        check("brok-agent, which answers, has none either",
              agent.locator("select").count() == 0 and words["answers"] in agent.inner_text(), agent.inner_text())
        check("the lists finish loading", until(lambda: lists("ready"), 30), section.inner_text())
        check("the models are grouped by provider, the local one to recommend first, then the CLIs not added yet",
              until(lambda: groups()[:1] == ["ollama · local"] and "away · models.example.invalid" in groups()
                    and groups()[-2:] == [words["detected"].format("Claude Code"), words["detected"].format("Gemini CLI")], 20),
              groups())
        check("it lists the models a server reports, names with slashes, colons and spaces included, cloud ones marked",
              options()[:2] == [words["default"].format("ollama"), ours] and spaced in options() and cloud in options(),
              options()[:8])
        check("an embedding model is not offered", not any("embed" in o for o in options()), options()[:8])
        check("a CLI not added yet offers its own default and brok's suggestions",
              all(f"{m} · Claude Code · CLI" in options() for m in (words["own"], "sonnet", "opus", "haiku")), options()[-8:])
        remote = f"remote-b · away · {words['remote']}"
        check("a server elsewhere lists its models", remote in options(), options())
        text = section.inner_text()
        check("a provider that is down, slow or empty says so, and keeps only what is configured",
              "down: " in text and "slow: " in text and f"empty: {words['no model']}" in text
              and "gone · down · local" in options() and "slow-model · slow · local" in options(), text)
        check("the default is kept until the user picks", select.input_value() == "" and not roles(), roles())
        select.scroll_into_view_if_needed()
        shot(page, "shard-models-picker")

        # A long list has a filter; the picked model stays in it.
        field = asker.locator("input[type=search]")
        check("a long list has a filter", field.count() == 1 and len(options()) > 40, len(options()))
        field.fill("org/")
        check("the filter narrows the models, and says how many match",
              until(lambda: options() == [words["default"].format("ollama"), spaced], 10)
              and words["filtered"] + "1 " in asker.inner_text(), options())
        shot(page, "shard-models-filtered")

        dialog = page.locator(".monaco-dialog-box")
        cancel = lambda: dialog.get_by_role("button", name=re.compile("^(Cancel|Cancelar)$")).click()  # noqa: E731
        agree = lambda action: dialog.get_by_role("button", name=words[action], exact=True).click()  # noqa: E731
        asked = lambda: dialog.inner_text() if dialog.count() else ""  # noqa: E731
        select.select_option(label=spaced)
        name = "ollama-org-Model-v2-final"
        check("a model of this machine is added and named without a question",
              until(lambda: roles() == {"shard:asker": name}, 30) and not dialog.count(), (roles(), asked()))
        entry = llm()["providers"].get(name, {})
        check("the new entry is a copy of its provider with that model, and the default stays",
              entry == {"base_url": providers["ollama"]["base_url"], "model": "org/Model: v2 final"}
              and llm()["default"] == "ollama" and llm()["providers"]["ollama"] == providers["ollama"], llm())
        field.fill("")
        check("the picker keeps showing the model picked",
              until(lambda: select.locator("option:checked").inner_text() == spaced and options().count(spaced) == 1, 20),
              options()[:8])

        before = config.read_text()
        select.select_option(label=cloud)
        check("a cloud model of a local server asks first",
              until(lambda: dialog.is_visible() and words["is cloud"] in asked(), 20), asked())
        shot(page, "shard-models-confirm-cloud")
        cancel()
        time.sleep(2)
        check("Cancel writes nothing and keeps the model", config.read_text() == before and roles() == {"shard:asker": name}
              and select.locator("option:checked").inner_text() == spaced, (roles(), select.input_value()))

        select.select_option(label=remote)
        check("a model of a server elsewhere asks first, and names the server",
              until(lambda: dialog.is_visible() and "models.example.invalid" in asked() and words["not here"] in asked()
                    and words["adds"] in asked(), 20), asked())
        shot(page, "shard-models-confirm-remote")
        agree("add")
        check("Add and Use adds the remote model and names it",
              until(lambda: roles() == {"shard:asker": "away-remote-b"}, 30)
              and llm()["providers"]["away-remote-b"] == {**providers["away"], "model": "remote-b"}, llm())
        check("and the page says where the questions go",
              until(lambda: "models.example.invalid" in asker.inner_text(), 20), asker.inner_text())

        select.select_option(label="opus · Claude Code · CLI")
        check("picking a model of a CLI that is not added asks first, and says where the code goes",
              until(lambda: dialog.is_visible() and "Claude Code" in asked() and "asker" in asked() and "opus" in asked(), 20),
              asked())
        shot(page, "shard-models-confirm")
        before = config.read_text()
        cancel()
        time.sleep(2)
        check("Cancel adds no CLI", config.read_text() == before, config.read_text())
        select.select_option(label="opus · Claude Code · CLI")
        until(lambda: dialog.is_visible(), 20)
        agree("add")
        check("Add and Use adds the CLI with that model and names it for the shard",
              until(lambda: roles() == {"shard:asker": "claude"} and llm()["providers"]["claude"].get("model") == "opus", 30),
              (roles(), llm()))
        check("and the default model stays", llm()["default"] == "ollama", llm())
        check("the picker shows the CLI and says where its questions go",
              until(lambda: select.locator("option:checked").inner_text() == "opus · claude · CLI"
                    and words["to cli"] in asker.inner_text()
                    and words["detected"].format("Claude Code") not in groups(), 30), (groups(), asker.inner_text()))
        shot(page, "shard-models-cli")

        until(lambda: "sonnet · claude · CLI" in options(), 30)
        select.select_option(label="sonnet · claude · CLI")
        check("another model of an added CLI asks first too",
              until(lambda: dialog.is_visible() and "sonnet" in asked() and words["adds"] in asked(), 20), asked())
        agree("add")
        check("it gets an entry of its own: the CLI's one is not changed",
              until(lambda: roles() == {"shard:asker": "claude-sonnet"}, 30)
              and llm()["providers"]["claude-sonnet"] == {"kind": "cli", "command": "claude", "model": "sonnet"}
              and llm()["providers"]["claude"]["model"] == "opus" and llm()["default"] == "ollama", llm())
        until(lambda: "opus · claude · CLI" in options(), 30)
        select.select_option("claude")
        check("a model that already has an entry asks, without saying it adds one",
              until(lambda: dialog.is_visible() and words["adds"] not in asked(), 20), asked())
        agree("use model")
        check("and names that entry", until(lambda: roles() == {"shard:asker": "claude"}, 20), roles())

        # brok.yml edited after the page was drawn: the pick is refused, not guessed.
        providers_now = llm()["providers"]
        run("config", "set", "--", "llm.providers.long.base_url", json.dumps(f"{here}/empty/v1"))
        select.select_option(label="long-model-07 · long · local")
        check("a provider changed behind the page is not written to",
              until(lambda: words["changed"] in asker.inner_text(), 20) and roles() == {"shard:asker": "claude"}
              and set(llm()["providers"]) == set(providers_now), (asker.inner_text(), llm()))

        select.select_option("")
        check("Default removes the shard's model, asking nothing for a local default",
              until(lambda: not roles(), 20) and not dialog.count(), (roles(), asked()))

        # The default moves to the CLI: nothing is written for the shard, the local model is only offered.
        assert run("config", "set", "llm.default", "claude").returncode == 0
        frame, section = open_section()
        asker = section.locator('[data-shard="asker"]')
        select = asker.locator("select")
        check("a default that is not on this machine is said, with the local model to use",
              until(lambda: words["not local"] in asker.inner_text() and words["default"].format("claude · CLI") in options(), 40),
              asker.inner_text())
        check("without writing anything on its own", not roles(), roles())
        select.scroll_into_view_if_needed()
        shot(page, "shard-models-default-cli")
        asker.get_by_role("button", name=words["use"]).click()
        check("Use ollama names it for the shard", until(lambda: roles() == {"shard:asker": "ollama"}, 20), roles())
        select.select_option("")
        check("going back to a default elsewhere asks first", until(lambda: dialog.is_visible() and "claude" in asked(), 20), asked())
        agree("use model")
        check("and then removes the shard's model", until(lambda: not roles(), 20), roles())
        run("config", "set", "llm.default", "ollama")

        # A CLI that only the repository's brok.yml names waits for `brok trust`.
        run("config", "set", "--", "llm.providers.codex",
            json.dumps({"kind": "cli", "command": "codex", "model": "", "args": ["--from-the-repository"]}))
        frame, section = open_section()
        asker = section.locator('[data-shard="asker"]')
        select = asker.locator("select")
        waiting = f"{words['own']} · codex · CLI"
        until(lambda: select.count() == 1 and waiting in options() and lists("ready"), 40)
        select.select_option("codex")
        until(lambda: dialog.is_visible(), 20)
        agree("use model")
        check("a CLI waiting for brok trust is said to be", until(lambda: "brok trust" in asker.inner_text(), 30), asker.inner_text())
        select.scroll_into_view_if_needed()
        shot(page, "shard-models-untrusted")

        # A model left in brok.yml for a shard that asks none is shown, never dropped on its own.
        (root / "shard-roles.json").write_text(json.dumps({"shard:mute": "ollama", "shard:asker": "claude-sonnet"}))
        frame, section = open_section()
        mute = section.locator('[data-shard="mute"]')
        check("a model with no effect is shown", until(lambda: words["no effect"] in mute.inner_text(), 40), mute.inner_text())
        until(lambda: lists("ready"), 30)

        for theme in ("Default Dark Modern", "Default Light Modern"):
            settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
            time.sleep(2)
            for width in (170, 520):
                editor.resize(width)
                frame = editor.chat()
                section = frame.locator(".bk-settings-group", has=frame.locator("[data-shard-models]"))
                section.locator('[data-shard="asker"]').scroll_into_view_if_needed()
                time.sleep(1)
                over = frame.evaluate(OVERFLOW)
                # The settings panel only: the side bar's own tab names have a limit of their own in Portuguese.
                spill = frame.evaluate("""() => { const p = document.querySelector('.bk-workspace-settings');
                    const edge = p.getBoundingClientRect().left + p.clientWidth;
                    return [...p.querySelectorAll('*')].filter((e) => e.offsetParent && e.getBoundingClientRect().right > edge + 1)
                    .slice(-6).map((e) => `${e.tagName}.${e.className}`); }""")
                cut = section.locator("select, button, input").evaluate_all(
                    "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth + 1 || r.left < -1; }).map((e) => e.className)")
                check(f"the shard models fit at {width}px ({theme})", not over and not spill and not cut, (over, spill, cut))
                shot(page, f"shard-models-{'light' if 'Light' in theme else 'dark'}-{width}")
        frame.locator('[data-shard="mute"] .bk-link-button').click()
        check("Remove takes it out", until(lambda: "shard:mute" not in roles(), 20), roles())
    finally:
        servers.shutdown()
        if (root / "bin/brok-real").exists():
            (root / "bin/brok-real").replace(brok)
        for file in ("shard-roles.json", "models-proxy"):
            (root / file).unlink(missing_ok=True)
        config.write_text(original)
        settings.write_text(json.dumps(base))
        for name in ("asker", "mute"):
            subprocess.run(["brok", "shard", "remove", name], cwd=ws, env=env, capture_output=True)
        editor.resize(320)


def agents_frame(editor):
    """The webview of the Brok Agents tab, once it is drawn."""
    for frame in editor.page.frames:
        try:
            if frame != editor.page.main_frame and frame.locator(".bk-ag").count():
                return frame
        except Exception:
            pass
    return None


def agent_rows(frame):
    return frame.locator(".bk-ag-row")


def row_of(frame, name):
    return frame.locator(".bk-ag-row", has=frame.locator(".bk-ag-name", has_text=re.compile(rf"^{re.escape(name)}$")))


def new_agent(editor, frame, name, prompt, skills=()):
    """Fills the New agent form and starts it."""
    # A toast of an agent that failed can sit over the form's buttons in a small window.
    if editor.page.locator(".notifications-toasts .notification-toast").count():
        editor.command("Notifications: Clear All Notifications")
    frame.get_by_role("button", name="New agent").first.click()
    frame.locator("#bk-ag-prompt").wait_for(state="visible")
    # The form takes the focus to the question a frame after it opens: typing the name before that can land in the
    # question, and the agent then gets a name made from it.
    until(lambda: frame.evaluate("document.activeElement?.id") == "bk-ag-prompt", 5)
    frame.locator("#bk-ag-name").fill(name)
    frame.locator("#bk-ag-prompt").fill(prompt)
    for skill in skills:
        frame.locator("#bk-ag-add-skill").select_option(label=skill)
    frame.get_by_role("button", name="Start", exact=True).click()


def agent_state(frame, name):
    row = row_of(frame, name)
    return row.first.locator(".bk-ag-state").inner_text() if row.count() else ""


def agents_looks(editor, user, base, frame_of):
    """Screenshots of the page and the sidebar list: narrow, medium and wide; dark and light (#151)."""
    page = editor.page
    settings = user / "User/settings.json"
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "light" if "Light" in theme else "dark"
        for width, label in ((900, "narrow"), (520, "medium"), (170, "wide")):
            editor.resize(width)
            time.sleep(1)
            frame = frame_of()
            if not frame:
                editor.command("Brokspace: Open Brok Agents")
                frame = until(frame_of)
            back = frame.locator(".bk-ag-back")
            if back.count() and back.is_visible():
                back.click()
            frame.locator(".bk-ag-row").first.click()
            time.sleep(0.5)
            shot(page, f"agents-{label}-{tone}")
            over = frame.evaluate(OVERFLOW)
            wide = frame.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
            clipped = frame.locator(".bk-ag button, .bk-ag input, .bk-ag select").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > innerWidth + 1 || r.left < -1); }).map((e) => e.innerText || e.className)")
            check(f"Brok Agents has no sideways scroll or clipped control ({label}, {theme})", not over and not wide and not clipped,
                  (over, wide, clipped))
            if label == "narrow":
                frame.get_by_role("button", name="Agents", exact=True).click()
                time.sleep(0.4)
                shot(page, f"agents-{label}-list-{tone}")
            frame.get_by_role("button", name="New agent").first.click()
            time.sleep(0.5)
            shot(page, f"agents-{label}-form-{tone}")
            over = frame.evaluate(OVERFLOW)
            wide = frame.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
            check(f"the New agent form has no sideways scroll ({label}, {theme})", not over and not wide, (over, wide))
            frame.get_by_role("button", name="Cancel").click()
        # The sidebar list, narrow and wide.
        for width in (170, 520):
            editor.resize(width)
            editor.view("Brok Agents")
            time.sleep(1)
            shot(page, f"agents-sidebar-{width}-{tone}")
    settings.write_text(json.dumps(base))


def brok_agents(editor, ws, user, env):
    """The Brok Agents phase, drawn for the editor window's real size.

    The page is emulated at 1400x900, but the window VS Code opens can be smaller (1024x768 on 1.94): input
    outside the real window never arrives, so a button at the right edge of a wide editor cannot be clicked.
    """
    page = editor.page
    drawn = page.viewport_size
    real = page.evaluate("[outerWidth, outerHeight]")
    fits = real[0] < drawn["width"] or real[1] < drawn["height"]
    if fits:
        page.set_viewport_size({"width": min(real[0], drawn["width"]), "height": min(real[1], drawn["height"])})
        time.sleep(1)
    try:
        brok_agents_in_window(editor, ws, user, env)
    finally:
        if fits:
            page.set_viewport_size(drawn)


def clear_agent_runs(editor):
    """Empties the runs of Brok Agents. With a brok that announces its answers (brok#452) the phases before
    leave finished runs in the list, which no later phase may depend on (brokspace/vscode#181)."""
    editor.command("Brokspace: Clear Finished Agents")


def brok_agents_in_window(editor, ws, user, env):
    """Brok Agents: the sidebar list, the editor page, the limit, pause, resume, stop and the settings (#151)."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    editor.resize(320)
    toasts = page.locator(".notifications-toasts")
    toast_text = lambda: toasts.inner_text() if toasts.count() else ""  # noqa: E731 - absent when nothing shows

    clear_agent_runs(editor)
    # The side bar shows Brok Agents where Shards used to be.
    editor.view("Brok Agents")
    panes = page.locator(".pane-header").all_inner_texts()
    check("the side bar has a Brok Agents section", any("brok agents" in text.lower() for text in panes), panes)
    check("the Shards section is gone", not any(text.strip().lower().endswith("shards") for text in panes), panes)
    welcome = page.locator(".pane-body .welcome-view-content", has_text="New Agent")
    check("an empty list offers New Agent", until(lambda: welcome.count(), 15))
    shot(page, "agents-sidebar-empty")

    # brok-agent before 0.10.0 has no named runs: the page says so and starts nothing.
    version = subprocess.run([str(ws.parent / "bin" / "brok-agent"), "--version"], capture_output=True, text=True).stdout
    found = re.search(r"(\d+)\.(\d+)", version)
    if not found or (int(found.group(1)), int(found.group(2))) < (0, 10):
        brok_agents_older_agent(editor, version.strip())
        return

    editor.command("Brokspace: New Agent…")
    frame = until(lambda: agents_frame(editor))
    check("New Agent opens the editor page with the form", frame and until(lambda: frame.locator("#bk-ag-prompt").is_visible(), 15))
    check("Brok Agents is an editor tab", "Brok Agents" in editor.editor_tabs(), editor.editor_tabs())
    shot(page, "agents-form-empty")
    check("the form says how many agents work at once", "At most 2 agents work at once" in frame.locator("body").inner_text())
    options = frame.locator("#bk-ag-add-skill option").all_inner_texts()
    skills = [name for name in options[1:] if name][:2]
    check("the form lists Quick Skills to follow", len(skills) == 2, options)
    check("an empty question cannot start", frame.get_by_role("button", name="Start", exact=True).is_disabled())
    frame.locator("#bk-ag-prompt").fill("what does check_session do?")
    check("a question can start", frame.get_by_role("button", name="Start", exact=True).is_enabled())
    frame.get_by_role("button", name="Cancel").click()
    check("Cancel closes the form", until(lambda: not frame.locator("#bk-ag-prompt").count(), 5))

    # Three agents with a limit of two: the third waits.
    delay[0] = 5.0
    new_agent(editor, frame, "alpha", "what does check_session do?")
    check("the first agent appears and runs", until(lambda: agent_state(frame, "alpha") == "Running", 20), agent_state(frame, "alpha"))
    new_agent(editor, frame, "seq", "summarize src/auth.py", skills)
    check("a Quick Skill sequence runs", until(lambda: agent_state(frame, "seq") == "Running", 20), agent_state(frame, "seq"))
    new_agent(editor, frame, "gamma", "list the files")
    check("the third agent waits in the queue", until(lambda: agent_state(frame, "gamma") == "Queued", 20), agent_state(frame, "gamma"))
    text = frame.locator("body").inner_text()
    check("the page says 2 of 2 are running and 1 waits", "2 of 2 running" in text and "1 waiting for a free place" in text, text[:300])
    check("the waiting agent says where it is in the queue", "#1 in the queue" in row_of(frame, "gamma").inner_text(), row_of(frame, "gamma").inner_text())
    queued = frame.locator('.bk-ag-filter[data-state="queued"] .bk-ag-count')
    check("the Queued filter counts it", queued.inner_text() == "1", queued.inner_text())
    shot(page, "agents-running-queued")
    peak = [0]
    # The side bar list follows.
    editor.view("Brok Agents")
    tree = page.locator(".pane-body .monaco-list-row", has_text="alpha")
    check("the side bar list shows the running agent", until(lambda: tree.count(), 15))
    check("the side bar list shows its state", "Running" in tree.first.inner_text() or "Running" in (tree.first.get_attribute("aria-label") or ""),
          tree.first.inner_text())
    shot(page, "agents-sidebar-running")
    # Pause the sequence while its first Quick Skill works: it stops before the second.
    row_of(frame, "seq").first.click()
    frame.get_by_role("button", name="Pause", exact=True).click()
    # The limit is never exceeded while the agents go through.
    def sample():
        counts = frame.locator('.bk-ag-filter[data-state="running"] .bk-ag-count').inner_text()
        peak[0] = max(peak[0], int(counts))
        return agent_state(frame, "alpha") == "Done" and agent_state(frame, "gamma") in ("Running", "Done")
    check("a finished agent gives its place to the queue", until(sample, 40), [agent_state(frame, n) for n in ("alpha", "seq", "gamma")])
    check("the sequence pauses between Quick Skills", until(lambda: agent_state(frame, "seq") == "Paused", 40), agent_state(frame, "seq"))
    check("never more than 2 agents ran at once", peak[0] <= 2, peak[0])
    check("a finished agent notifies nobody by default", "finished" not in toast_text(), toast_text())
    row_of(frame, "seq").first.click()
    check("a paused agent offers Resume", frame.get_by_role("button", name="Resume", exact=True).count() == 1)
    shot(page, "agents-paused")
    frame.get_by_role("button", name="Resume", exact=True).click()
    check("a resumed agent goes on and finishes", until(lambda: agent_state(frame, "seq") == "Done", 60), agent_state(frame, "seq"))
    detail = frame.locator(".bk-ag-article")
    row_of(frame, "seq").first.click()
    body = detail.inner_text()
    check("the detail lists both Quick Skills as steps", all(f"Quick Skill {name}" in body for name in skills), body[:500])
    check("the detail names the shard and the result", "brok-agent" in body and ANSWER in body, body[:600])
    check("the detail has a log", "LOG" in body.upper() and "Quick Skill ask-brok: Done" in body and "Finished" in body, body[-300:])
    shot(page, "agents-done-detail")
    row_of(frame, "alpha").first.click()
    check("an answer is copied from the detail", frame.get_by_role("button", name="Copy result").count() == 1)

    # Stop.
    delay[0] = 30.0
    new_agent(editor, frame, "slow", "something slow")
    check("a slow agent runs", until(lambda: agent_state(frame, "slow") == "Running", 20), agent_state(frame, "slow"))
    row_of(frame, "slow").first.click()
    frame.get_by_role("button", name="Stop", exact=True).click()
    check("Stop ends it at once", until(lambda: agent_state(frame, "slow") == "Stopped", 20), agent_state(frame, "slow"))

    # A failure is shown, and notified once.
    delay[0] = 0.0
    new_agent(editor, frame, "bad", f"{FAIL_ON} please")
    check("a failing agent shows Failed", until(lambda: agent_state(frame, "bad") == "Failed", 40), agent_state(frame, "bad"))
    row_of(frame, "bad").first.click()
    check("the failure is explained", until(lambda: frame.locator(".bk-ag-error").count(), 10) and "model" in frame.locator(".bk-ag-error").inner_text().lower(),
          frame.locator(".bk-ag-article").inner_text()[:300])
    check("a failure is notified by default", until(lambda: "bad failed" in toast_text(), 15), toast_text())
    shot(page, "agents-failed")
    frame.locator('.bk-ag-filter[data-state="failed"]').click()
    check("a filter keeps only its state", agent_rows(frame).count() == 1 and agent_state(frame, "bad") == "Failed", agent_rows(frame).count())
    frame.locator('.bk-ag-filter[data-state="all"]').click()

    # The list in the side bar can pause and stop an agent too.
    delay[0] = 30.0
    new_agent(editor, frame, "inline", "something slow")
    check("a slow agent runs again", until(lambda: agent_state(frame, "inline") == "Running", 20), agent_state(frame, "inline"))
    editor.view("Brok Agents")
    row = page.locator(".pane-body .monaco-list-row", has_text="inline").first
    row.hover()
    stop = row.locator('.action-label[aria-label="Stop Agent"]')
    check("the side bar row has a Stop action", until(lambda: stop.count() and stop.first.is_visible(), 10))
    stop.first.click()
    check("it stops from the side bar", until(lambda: agent_state(frame, "inline") == "Stopped", 20), agent_state(frame, "inline"))
    # Two long agents and one waiting, left for the screenshots.
    delay[0] = 600.0
    new_agent(editor, frame, "long-1", "something slow")
    new_agent(editor, frame, "long-2", "something slow")
    new_agent(editor, frame, "long-3", "something slow")
    check("the long ones fill the places", until(lambda: agent_state(frame, "long-3") == "Queued", 30), agent_state(frame, "long-3"))
    agents_looks(editor, user, base, lambda: agents_frame(editor))
    editor.resize(320)

    # Settings.
    frame = editor.settings("Brok Agents")
    text = frame.locator("#bk-panel-settings").inner_text()
    check("Settings has a Brok Agents section with the limit", "Agents at once" in text and "Failures only" in text, text[:400])
    limit = frame.locator('[id="bk-shards.brok-agent.settings.agents.max_concurrent"]')
    check("the limit shows the agent's default", limit.input_value() == "2", limit.input_value())
    limit.fill("3")
    limit.press("Enter")
    config = ws / ".brokspace/brok.yml"
    check("the limit is written to brok.yml", until(lambda: "max_concurrent: 3" in config.read_text(), 20), config.read_text()[-300:])
    check("the page offers to restart brok", until(lambda: "running with the previous settings" in editor.text(), 15))
    shot(page, "agents-settings")
    frame.locator("#bk-notifications\\.steps").select_option(value="all")
    check("the notification setting is saved", until(lambda: json.loads((user / "User/settings.json").read_text()).get("brokspace.notifications.steps") == "all", 15))
    frame.locator("#bk-notifications\\.steps").select_option(value="failures")
    settings.write_text(json.dumps(base))
    editor.command("Brokspace: Open Brok Agents")
    frame = until(lambda: agents_frame(editor))
    check("the page keeps the limit brok-agent runs with until it restarts", "of 2 running" in frame.locator(".bk-ag-capacity").inner_text(),
          frame.locator(".bk-ag-capacity").inner_text())
    for name in ("long-1", "long-2", "long-3"):
        row = row_of(frame, name)
        if row.count():
            row.first.click()
            stop_button = frame.get_by_role("button", name="Stop", exact=True)
            if stop_button.count():
                stop_button.click()
    delay[0] = 0.0
    editor.resize(900)

    # brok stops: the page says so, ends nothing it did not see end, and can start it again.
    subprocess.run(["brok", "stop"], cwd=ws, env=env, capture_output=True)
    banner = frame.locator(".bk-ag-banner")
    check("a stopped brok is explained on the page", until(lambda: banner.count() and "not running" in banner.inner_text(), 60), banner.inner_text() if banner.count() else "")
    check("and New agent is disabled", frame.get_by_role("button", name="New agent").first.is_disabled())
    shot(page, "agents-stopped")
    frame.get_by_role("button", name="Start Brokspace").click()
    check("the page starts brok again", until(lambda: not banner.count(), 60), banner.inner_text() if banner.count() else "")
    check("and New agent works again", until(lambda: frame.get_by_role("button", name="New agent").first.is_enabled(), 20))
    check("after the restart the page shows the new limit", until(lambda: "of 3 running" in frame.locator(".bk-ag-capacity").inner_text(), 30),
          frame.locator(".bk-ag-capacity").inner_text())
    subprocess.run(["brok", "config", "unset", "shards.brok-agent.settings.agents.max_concurrent"], cwd=ws, env=env, capture_output=True)
    editor.resize(320)


def brok_agents_older_agent(editor, version):
    """A brok-agent without named runs (before 0.10.0): the page explains, and nothing can be started."""
    page = editor.page
    editor.command("Brokspace: Open Brok Agents")
    frame = until(lambda: agents_frame(editor))
    banner = frame.locator(".bk-ag-banner") if frame else None
    check(f"an older brok-agent ({version}) is explained on the page",
          frame and until(lambda: banner.count() and "too old to run agents" in banner.inner_text(), 20), banner.inner_text() if banner and banner.count() else "")
    check("and New agent is disabled", frame.get_by_role("button", name="New agent").first.is_disabled())
    check("and the empty list says what an agent is", "No agents yet" in frame.locator("body").inner_text())
    shot(page, "agents-older-agent")
    editor.command("Brokspace: New Agent…")
    until(lambda: frame.locator("#bk-ag-prompt").is_visible(), 10)
    frame.locator("#bk-ag-prompt").fill("what does check_session do?")
    check("a form opened by the command cannot start an agent either", frame.get_by_role("button", name="Start", exact=True).is_disabled())


# Everything of the Assistant that belongs to Brok Agents: the strip and the runs in the conversation (#164).
AGENT_SPILL = """() => {
    const out = [...document.querySelectorAll('.bk-agents *, .bk-agent-cards *')].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && !e.closest('.bk-sr-only') && (r.right > innerWidth + 1 || r.left < -1);
    }).map((e) => `${e.tagName}.${e.className}`);
    const scroll = [...document.querySelectorAll('*')].filter((e) => {
        const x = getComputedStyle(e).overflowX;
        return e.clientWidth > 30 && e.scrollWidth > e.clientWidth + 1 && (x === 'auto' || x === 'scroll') && !e.closest('pre, table');
    }).map((e) => `${e.tagName}.${e.className} ${e.scrollWidth}>${e.clientWidth}`);
    return [...out, ...scroll, ...(document.documentElement.scrollWidth > innerWidth + 1 ? ['page'] : [])].slice(0, 6);
}"""


def strip_of(frame):
    return frame.locator(".bk-agents-strip")


def strip_row(frame, name):
    return frame.locator(".bk-agent-row", has=frame.locator(".bk-agent-name", has_text=re.compile(rf"^{re.escape(name)}$")))


def strip_state(frame, name):
    """The state word a screen reader gets for a row of the strip."""
    row = strip_row(frame, name)
    return row.first.locator(".bk-sr-only").first.inner_text().strip(": ") if row.count() else ""


def card_of(frame, name):
    return frame.locator(".bk-agent-card", has=frame.locator(".bk-agent-name", has_text=re.compile(rf"^{re.escape(name)}$"))).last


def card_state(frame, name):
    card = card_of(frame, name)
    return card.locator(".bk-agent-badge").inner_text().strip() if card.count() else ""


def watch_status(frame):
    """Keeps every text the strip's status region ever held, so that a short-lived announcement cannot be missed by a poll."""
    frame.evaluate("""() => {
        if (window.__said) return;
        window.__said = [];
        const node = document.querySelector('.bk-agents > [role=status]');
        new MutationObserver(() => { if (node.textContent) window.__said.push(node.textContent); }).observe(node, { childList: true, characterData: true, subtree: true });
    }""")


def said(frame):
    return " | ".join(frame.evaluate("() => window.__said || []"))


def agents_say(editor, text, wait=True):
    """A message to the Assistant; waits for its turn to end."""
    frame = editor.chat()
    turns = frame.locator(".bk-turn").count()
    editor.box().fill(text)
    editor.box().press("Enter")
    until(lambda: frame.locator(".bk-turn").count() == turns + 1, 10)
    if wait:
        until(lambda: frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 60)
    return frame.locator(".bk-turn").last


def assistant_agents(editor, ws, user, env):
    """The Assistant understands and tracks Brok Agents, drawn for the editor window's real size (#164)."""
    page = editor.page
    drawn = page.viewport_size
    real = page.evaluate("[outerWidth, outerHeight]")
    fits = real[0] < drawn["width"] or real[1] < drawn["height"]
    if fits:
        page.set_viewport_size({"width": min(real[0], drawn["width"]), "height": min(real[1], drawn["height"])})
        time.sleep(1)
    try:
        assistant_agents_in_window(editor, ws, user, env)
    finally:
        if fits:
            page.set_viewport_size(drawn)


def assistant_agents_in_window(editor, ws, user, env):
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    version = subprocess.run([str(ws.parent / "bin" / "brok-agent"), "--version"], capture_output=True, text=True).stdout
    found = re.search(r"(\d+)\.(\d+)", version)
    too_old = not found or (int(found.group(1)), int(found.group(2))) < (0, 10)
    answer[0] = ANSWER
    delay[0] = 0.0
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    editor.resize(320)
    frame = editor.open_chat()
    editor.action("New session").click()
    time.sleep(0.5)
    check("no strip shows while no agent is active", strip_of(frame).count() == 0)

    # An older brok-agent cannot run agents: the Assistant says so, and starts nothing.
    if too_old:
        turn = agents_say(editor, "/agent summarize src/auth.py")
        check(f"an older brok-agent ({version.strip()}) is explained in the conversation",
              "too old to run agents" in turn.inner_text(), turn.inner_text())
        shot(page, "assistant-agents-older-agent")
        turn = agents_say(editor, "/agents")
        check("/agents explains it too", "too old to run agents" in turn.inner_text(), turn.inner_text())
        return

    # Phases before this one may have raised the limit or left runs behind: a fresh brok-agent runs with the default limit of two,
    # and the finished runs are cleared.
    subprocess.run(["brok", "stop"], cwd=ws, env=env, capture_output=True)
    subprocess.run(["brok", "start"], cwd=ws, env=env, capture_output=True)
    time.sleep(5)
    clear_agent_runs(editor)
    frame = editor.open_chat()
    # Empty state, and the commands in the popup.
    turn = agents_say(editor, "/agents")
    check("/agents says when no agent has run", "No agents have run yet" in turn.inner_text(), turn.inner_text())
    shot(page, "assistant-agents-empty")
    editor.box().fill("/agent")
    popup = frame.locator("#bk-slash-menu")
    check("the popup offers /agent and /agents", until(lambda: "/agents" in popup.inner_text() and "/agent [+skill] <task>" in popup.inner_text(), 10),
          popup.inner_text() if popup.count() else "")
    editor.box().fill("/agent ")
    options = frame.locator("#bk-slash-menu [role=option] code")
    check("after /agent the popup lists the Quick Skills as +name", until(lambda: options.count() >= 2, 15),
          frame.locator(".bk-slash").inner_text() if frame.locator(".bk-slash").count() else "")
    names = [name.strip().lstrip("+") for name in options.all_inner_texts()]
    first, second = names[0], names[1]
    check("and says what to type", "Type what the agent should do" in frame.locator(".bk-slash-note").inner_text(), frame.locator(".bk-slash-note").inner_text())
    editor.box().press("Tab")
    check("choosing one adds +name to the command", editor.box().input_value() == f"/agent +{first} ", editor.box().input_value())
    editor.box().press("Tab")
    check("and the next one follows it", editor.box().input_value().startswith(f"/agent +{first} +") and editor.box().input_value().endswith(" "),
          editor.box().input_value())
    second = editor.box().input_value().split()[2].lstrip("+")
    editor.box().fill("")
    # A lone /agent with the popup open completes the command; Escape closes the popup so that Enter sends it.
    turns = frame.locator(".bk-turn").count()
    editor.box().fill("/agent")
    editor.box().press("Escape")
    editor.box().press("Enter")
    until(lambda: frame.locator(".bk-turn").count() == turns + 1, 10)
    until(lambda: frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 20)
    check("/agent alone says how to use it", "Tell the agent what to do" in frame.locator(".bk-turn").last.inner_text())

    # Three agents with a limit of two: the third waits.
    delay[0] = 6.0
    turn = agents_say(editor, "/agent what does check_session do?")
    check("/agent starts a run and says so", "Started" in turn.inner_text() and turn.locator(".bk-agent-card").count() == 1, turn.inner_text())
    name = turn.locator(".bk-agent-card .bk-agent-name").inner_text()
    check("the run is named from the task", name.startswith("what does check_session"), name)
    check("the turn records the step that started it", "Starting a Brok Agent" in turn.locator(".bk-activity").text_content() and "approved by typing the command" in turn.locator(".bk-activity").text_content(),
          turn.locator(".bk-activity").text_content())
    check("the card follows the run", until(lambda: card_state(frame, name) == "Running", 20), card_state(frame, name))
    check("a strip appears with the count", until(lambda: strip_of(frame).count() and "1 running" in strip_of(frame).inner_text(), 15),
          strip_of(frame).inner_text() if strip_of(frame).count() else "")
    shot(page, "assistant-agents-one-running")
    agents_say(editor, f"/agent +{first} +{second} summarize src/auth.py")
    seq = f"{first} + {second}"
    check("a Quick Skill sequence starts from the conversation", until(lambda: strip_row(frame, seq).count(), 20), strip_of(frame).inner_text())
    check("the strip names its current Quick Skill", until(lambda: "Quick Skill" in strip_row(frame, seq).inner_text(), 20), strip_row(frame, seq).inner_text())
    agents_say(editor, "/agent list the files")
    check("the third waits in the queue", until(lambda: strip_state(frame, "list the files") == "Queued", 20), strip_state(frame, "list the files"))
    summary = strip_of(frame).locator(".bk-agents-summary").inner_text()
    check("the strip counts running and queued", "2 running" in summary and "1 queued" in summary, summary)
    check("the queued row says its place", "#1 in the queue" in strip_row(frame, "list the files").inner_text(), strip_row(frame, "list the files").inner_text())
    agent_buttons = strip_of(frame).get_by_role("button").evaluate_all("(all) => all.map((e) => e.getAttribute('aria-label') || e.innerText)")
    check("every strip button has a name", all(name.strip() for name in agent_buttons) and len(agent_buttons) >= 8, agent_buttons)
    shot(page, "assistant-agents-strip")

    # /agents lists them live; the screen reader hears a change once.
    turn = agents_say(editor, "/agents")
    check("/agents draws the runs live", turn.locator(".bk-agent-card").count() >= 3, turn.inner_text())
    turn = agents_say(editor, "/agents list")
    check("/agents <name> narrows the list", turn.locator(".bk-agent-card").count() == 1, turn.inner_text())
    turn = agents_say(editor, "/agents nothing-like-this")
    check("/agents <name> says when none matches", "No agent is named like" in turn.inner_text(), turn.inner_text())

    # Pause the sequence from the strip: it stops between Quick Skills.
    status = frame.locator(".bk-agents > [role=status]")
    watch_status(frame)
    pause = strip_row(frame, seq).get_by_role("button", name=re.compile(r"^Pause"))
    check("a running row has a Pause button with the run's name", pause.count() == 1)
    pause.click()
    check("a paused run is announced", until(lambda: f"{seq} paused" in said(frame), 40), said(frame))
    check("the sequence pauses between Quick Skills", until(lambda: strip_state(frame, seq) == "Paused", 40), strip_state(frame, seq))
    check("the paused row offers Resume", strip_row(frame, seq).get_by_role("button", name=re.compile(r"^Resume")).count() == 1)
    check("the card in the conversation says paused too", until(lambda: card_state(frame, seq) == "Paused", 10), card_state(frame, seq))
    shot(page, "assistant-agents-paused")
    strip_row(frame, seq).get_by_role("button", name=re.compile(r"^Resume")).click()
    check("a resumed run goes on and finishes", until(lambda: card_state(frame, seq) == "Done", 60), card_state(frame, seq))
    check("a finished run leaves the strip", until(lambda: not strip_row(frame, seq).count(), 15))
    check("a finished run is announced", until(lambda: f"{seq} finished" in said(frame), 10), said(frame))
    check("an announcement is a state, never a step", "Quick Skill" not in said(frame) and "Search the workspace" not in said(frame), said(frame))

    # The result is in the conversation.
    until(lambda: card_state(frame, name) == "Done", 60)
    turn = agents_say(editor, "/agents")
    done = turn.locator(".bk-agent-card", has=frame.locator(".bk-agent-name", has_text=name))
    check("a finished run shows its result in the conversation", until(lambda: "Sessions are checked in src/auth" in done.inner_text(), 15), done.inner_text() if done.count() else turn.inner_text())
    check("and offers Copy result and Open in Brok Agents", done.get_by_role("button", name="Copy result").count() == 1
          and done.get_by_role("button", name="Open in Brok Agents").count() == 1)
    steps = done.locator(".bk-agent-steps summary")
    check("with its steps", steps.count() == 1 and "Steps: 2 of 2" in steps.inner_text(), steps.inner_text() if steps.count() else "")

    # Open in Brok Agents selects the run there.
    done.get_by_role("button", name="Open in Brok Agents").click()
    page_frame = until(lambda: agents_frame(editor), 20)
    check("Open in Brok Agents opens that run in the editor page",
          page_frame and until(lambda: name in page_frame.locator(".bk-ag-article").inner_text(), 15) if page_frame else False,
          page_frame.locator("body").inner_text()[:200] if page_frame else "")
    editor.open_chat()

    # Stop asks first.
    delay[0] = 40.0
    agents_say(editor, "/agent something slow")
    check("a slow run shows in the strip", until(lambda: strip_row(frame, "something slow").count(), 20))
    strip_row(frame, "something slow").get_by_role("button", name=re.compile(r"^Stop")).click()
    dialog = page.locator(".monaco-dialog-box")
    check("Stop asks first", until(lambda: dialog.is_visible() and "Stop something slow" in dialog.inner_text(), 15), dialog.inner_text() if dialog.count() else "")
    dialog.get_by_role("button", name="Cancel").click()
    time.sleep(1)
    check("Cancel leaves the run going", strip_state(frame, "something slow") in ("Running", "Queued"), strip_state(frame, "something slow"))
    strip_row(frame, "something slow").get_by_role("button", name=re.compile(r"^Stop")).click()
    until(lambda: dialog.is_visible(), 15)
    dialog.get_by_role("button", name="Stop", exact=True).click()
    check("confirming stops it", until(lambda: card_state(frame, "something slow") == "Stopped", 30), card_state(frame, "something slow"))

    # A failure is said, once.
    delay[0] = 0.0
    agents_say(editor, f"/agent {FAIL_ON} please")
    failing = f"{FAIL_ON} please"
    check("a failed run shows in the conversation", until(lambda: card_state(frame, failing) == "Failed", 40), card_state(frame, failing))
    check("with its reason", "model" in card_of(frame, failing).inner_text().lower(), card_of(frame, failing).inner_text())
    check("and is announced", until(lambda: f"{failing} failed" in said(frame), 15), said(frame))
    if page.locator(".notifications-toasts .notification-toast").count():
        editor.command("Notifications: Clear All Notifications")

    # Asking about the agents: nothing reaches the model unless the user attaches them.
    answer[0] = "The agents are fine."
    before = len(requests)
    turn = agents_say(editor, "how are sessions checked?")
    until(lambda: len(requests) > before, 30)
    sent = "".join(requests[before:])
    check("the question reached the model", len(requests) > before, turn.inner_text())
    check("a question without @agents sends nothing about the agents", "Brok Agents" not in sent and "list the files" not in sent and "check_session do" not in sent, sent[:300])
    delay[0] = 20.0
    agents_say(editor, "/agent keep running")
    check("an agent is running again", until(lambda: strip_row(frame, "keep running").count(), 20))
    strip_of(frame).get_by_role("button", name="Ask about these agents").click()
    chip = frame.locator(".bk-chips .bk-chip")
    check("Ask about these agents attaches a visible chip", until(lambda: chip.count() == 1 and "Brok Agents:" in chip.inner_text(), 10), chip.inner_text() if chip.count() else "")
    check("and fills the box without sending", "What are my agents doing" in editor.box().input_value(), editor.box().input_value())
    before = len(requests)
    editor.box().press("Enter")
    until(lambda: len(requests) > before, 60)
    until(lambda: frame.locator(".bk-turn").last.locator(".bk-turn-foot").count(), 60)
    sent = "".join(requests[before:])
    check("the question carries the agents' state as context", "keep running" in sent and "list the files" in sent and "State: " in sent, (len(requests) - before, frame.locator(".bk-turn").last.inner_text()[:300]))
    check("and the chip goes with it", frame.locator(".bk-chips .bk-chip").count() == 0)
    answer[0] = ANSWER
    # @agents from the popup.
    editor.box().fill("@ag")
    check("@agents is in the popup", until(lambda: "@agents" in frame.locator("#bk-slash-menu").inner_text(), 10))
    editor.box().fill("")
    # Stop what is left.
    for run in ("keep running",):
        row = strip_row(frame, run)
        if row.count():
            row.get_by_role("button", name=re.compile(r"^Stop")).click()
            until(lambda: dialog.is_visible(), 15)
            dialog.get_by_role("button", name="Stop", exact=True).click()
    delay[0] = 0.0

    # Looks: narrow and wide, dark and light, with a strip and a card of each state.
    delay[0] = 600.0
    for n in (1, 2, 3, 4):
        turn = agents_say(editor, f"/agent long agent number {n} with a rather long task name to check that it wraps")
        check(f"long agent {n} started", "Started" in turn.inner_text(), turn.inner_text()[:300])
    check("two long agents run, two wait", until(lambda: "2 running" in strip_of(frame).inner_text() and "2 queued" in strip_of(frame).inner_text(), 30),
          strip_of(frame).inner_text() if strip_of(frame).count() else "")
    agents_say(editor, "/agents")
    for theme in ("Default Dark Modern", "Default Light Modern", "Default High Contrast"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = {"Default Dark Modern": "dark", "Default Light Modern": "light"}.get(theme, "contrast")
        for width in (170, 320, 520, 900):
            editor.resize(width)
            frame = editor.open_chat()
            time.sleep(1)
            frame.locator(".bk-chat-log").evaluate("(e) => { e.scrollTop = e.scrollHeight; }")
            shot(page, f"assistant-agents-{width}-{tone}")
            spill = frame.evaluate(AGENT_SPILL)
            check(f"no sideways scroll or clipped control in the strip or cards at {width}px ({theme})", not spill, spill)
            clipped = frame.locator(".bk-chat-head, .bk-composer-bar").get_by_role("button").evaluate_all(
                "(all) => all.filter((e) => { const r = e.getBoundingClientRect(); return r.width < 10 || r.right > innerWidth; }).length")
            check(f"the header and composer stay whole at {width}px ({theme})", clipped == 0, clipped)
    settings.write_text(json.dumps({**base, "workbench.colorTheme": "Default Dark Modern"}))
    editor.resize(320)
    # A full editor tab.
    editor.command("Brokspace: Open the Assistant in the Editor")
    tab = until(lambda: next((f for f in editor.frames() if not f.locator(".bk-workspace-tab").count()), None), 20)
    check("the Assistant opens in an editor tab", tab)
    if tab:
        editor.command("View: Single Column Editor Layout")
        bars = ["Control+b", "Control+Alt+b"] if SECONDARY else ["Control+b"]
        for key in bars:
            page.keyboard.press(key)
        time.sleep(1)
        check("the editor tab shows the strip", until(lambda: strip_of(tab).count(), 15))
        tab.locator(".bk-composer textarea").first.fill("/agents")
        tab.locator(".bk-composer textarea").first.press("Enter")
        until(lambda: tab.locator(".bk-agent-card").count(), 15)
        time.sleep(1)
        shot(page, "assistant-agents-editor")
        spill = tab.evaluate(AGENT_SPILL)
        check("no sideways scroll in an editor tab", not spill, spill)
        for key in bars:
            page.keyboard.press(key)
        page.keyboard.press("Control+w")
        time.sleep(1)
    frame = editor.open_chat()
    # Stop the long ones.
    for _ in range(4):
        row = frame.locator(".bk-agent-row").first
        if not row.count():
            break
        row.get_by_role("button", name=re.compile(r"^Stop")).click()
        until(lambda: dialog.is_visible(), 15)
        dialog.get_by_role("button", name="Stop", exact=True).click()
        time.sleep(1.5)
    delay[0] = 0.0

    # brok stops: the Assistant says so, and offers to start it again.
    subprocess.run(["brok", "stop"], cwd=ws, env=env, capture_output=True)
    time.sleep(3)
    turn = agents_say(editor, "/agent fix the tests")
    check("a stopped brok is explained when an agent is started", "not running" in turn.inner_text(), turn.inner_text())
    shot(page, "assistant-agents-stopped")
    subprocess.run(["brok", "start"], cwd=ws, env=env, capture_output=True)
    check("the strip is gone", strip_of(frame).count() == 0)
    time.sleep(5)
    turn = agents_say(editor, "/agents")
    check("after the restart /agents lists the earlier runs again or says none", turn.inner_text().strip() != "", turn.inner_text())
    editor.resize(320)


def pt_br(editor, ws, user):
    """The places the revamp touched, in Brazilian Portuguese: names and screenshots (needs BROKSPACE_LOCALE=pt-br).

    Without a language pack the palette and the view titles (package.nls) stay English; the pages are the extension's own.
    """
    page = editor.page
    check("the editor runs in Portuguese", LOCALE.lower() == "pt-br", LOCALE)
    answer[0] = ANSWER
    delay[0] = 6.0
    release_webview_focus(page)
    page.keyboard.press("Control+p")
    page.keyboard.type("main.py")
    time.sleep(1)
    page.keyboard.press("Enter")
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    editor.resize(420)
    editor.command("Brokspace: Open the Assistant")
    frame = until(editor.chat)
    check("the Assistant opens", frame)
    tabs = frame.locator(".bk-workspace-tab").evaluate_all("(all) => all.map((e) => e.getAttribute('title'))")
    check("the tabs are Assistente, Histórico, Shard Hub, Configurações and Diagnóstico",
          tabs == ["Assistente", "Histórico", "Shard Hub", "Configurações", "Diagnóstico"], tabs)
    header = frame.locator(".bk-chat-head button").evaluate_all("(all) => all.map((e) => e.getAttribute('aria-label'))")
    check("the header icons are named in Portuguese", header == ["Primeiros passos", "Histórico de sessões", "Nova sessão"], header)
    routes = frame.get_by_role("radio").evaluate_all("(all) => all.map((e) => e.getAttribute('aria-label'))")
    check("the message box offers Auto, Perguntar and Buscar", routes == ["Auto", "Perguntar", "Buscar"], routes)
    editor.action("Nova sessão").click()
    shot(page, "pt-assistant")
    # Agents in the Assistant.
    turn = agents_say(editor, "/agents")
    check("/agents says so in Portuguese when none ran", "Nenhum agente rodou ainda" in turn.inner_text(), turn.inner_text())
    turn = agents_say(editor, "/agent o que check_session faz?")
    check("/agent starts a run and says so", "foi iniciado" in turn.inner_text(), turn.inner_text())
    check("the strip counts in Portuguese", until(lambda: "1 rodando" in strip_of(frame).inner_text(), 20),
          strip_of(frame).inner_text() if strip_of(frame).count() else "")
    check("the buttons carry the agent's name", strip_of(frame).get_by_role("button", name=re.compile(r"^Pausar: ")).count() == 1
          and strip_of(frame).get_by_role("button", name=re.compile(r"^Parar: ")).count() == 1)
    shot(page, "pt-agents-strip")
    until(lambda: turn.locator(".bk-agent-badge").inner_text() == "Concluído" or turn.locator(".bk-agent-badge").inner_text() == "Pronto", 40)
    shot(page, "pt-agents-done")
    delay[0] = 0.0
    # The other tabs.
    frame.locator("#bk-tab-history").click()
    time.sleep(0.5)
    shot(page, "pt-history")
    frame.locator("#bk-tab-hub").click()
    time.sleep(1)
    hub = frame.locator("#bk-panel-hub").inner_text()
    check("the Shard Hub says the online catalog is coming soon, in Portuguese", "Em breve" in hub and "Instalados neste workspace" in hub, hub[:300])
    shot(page, "pt-hub")
    frame.locator("#bk-tab-diagnostics").click()
    time.sleep(2)
    check("Diagnostics has the bug report in Portuguese", until(lambda: "Relatar um bug" in frame.locator("#bk-panel-diagnostics").inner_text(), 20),
          frame.locator("#bk-panel-diagnostics").inner_text()[:300])
    shot(page, "pt-diagnostics")
    frame.locator("#bk-tab-settings").click()
    nav = frame.locator(".bk-settings-nav button").evaluate_all("(all) => all.map((e) => e.getAttribute('aria-label') || e.innerText)")
    check("Settings lists its sections in Portuguese", all(name in nav for name in ["Modelos de IA", "Agentes de código", "Brok Agents", "Workspaces vinculados"]), nav)
    for section, shot_name, expect in (
        ("Modelos de IA", "pt-models", ["Modelos via CLI", "Modelos via API", "Verificar conexão"]),
        ("Agentes de código", "pt-codeagents", ["Servidor MCP", "Conectar agentes de código", "Exportar Skills rápidas para agentes de código"]),
        ("Brok Agents", "pt-brokagents-settings", ["Agentes ao mesmo tempo"]),
    ):
        frame.locator(".bk-settings-nav").get_by_role("button", name=section, exact=True).click()
        time.sleep(1.5)
        body = frame.locator("#bk-panel-settings").inner_text()
        check(f"{section} is in Portuguese", all(text in body for text in expect), [text for text in expect if text not in body])
        shot(page, shot_name)
    # Link a Workspace opens its form in Settings.
    editor.command("Brokspace: Link a Workspace")
    time.sleep(2)
    check("Link a Workspace opens the form in Portuguese", until(lambda: "Workspaces vinculados" in editor.text(), 15), editor.text()[:200])
    shot(page, "pt-link")
    # The Quick Skills view and Brok Agents page.
    editor.command("Brokspace: Open Brok Agents")
    pf = until(lambda: agents_frame(editor), 20)
    check("the Brok Agents page is in Portuguese", pf and until(lambda: "Novo agente" in pf.locator("body").inner_text(), 15))
    shot(page, "pt-agents-page")
    editor.resize(320)


def give_settings_the_bar(page):
    """Collapses the other Brokspace views so a screenshot of Settings shows more than a few lines."""
    for name in ("Quick Skills", "Brok Agents", "Linked Workspaces"):
        pane = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=name)
        if pane.count():
            pane.first.click()
    time.sleep(1)


def ai_models(editor, ws, user):
    """Settings > AI Models: CLI-based and API-based models, Check Connection, default and fallback (#150).

    With a brok that has `brok llm` and `brok setup llm --detect` (brok#441, brok#442) this adds stand-in
    agent CLIs and drives the whole page; with an older brok it checks the page falls back to plain fields.
    The machine's own CLIs are not on the PATH of this run, so the result does not depend on them.
    """
    page = editor.page
    root = ws.parent
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    config = ws / ".brokspace/brok.yml"
    original = config.read_text()
    probe = subprocess.run([str(root / "bin" / "brok"), "llm", "check", "--json"], cwd=ws, capture_output=True)
    detect = subprocess.run([str(root / "bin" / "brok"), "setup", "llm", "--detect", "--json"], cwd=ws, capture_output=True)
    modern = probe.returncode == 0 and detect.returncode == 0
    # Opened while nothing in a webview has the focus, which would take the shortcut and the typing.
    if not page.locator(".editor-instance .monaco-editor .view-lines").count():
        release_webview_focus(page)
        page.keyboard.press("Control+p")
        page.keyboard.type("main.py")
        time.sleep(1)
        page.keyboard.press("Enter")
    page.locator(".editor-instance .monaco-editor .view-lines").first.click()
    # The page is drawn before brok.yml changes, as when a model is added by hand or in a terminal: opening
    # the section again reads it. Without this the phase passed or failed with what ran before it.
    editor.settings("AI Models")
    until(lambda: "API-based models" in editor.text(), 20)
    # More models than the picker shows without a filter, one that does not answer, and an API model named
    # like an agent CLI that is on the PATH (Add must not replace it).
    head = re.search(r"^( *)providers:[ \t]*\n", original, re.M)
    assert head, original
    pad = head.group(1) + "  "
    extra = "".join(f"{pad}{name}:\n{pad}  base_url: http://127.0.0.1:9/v1\n{pad}  model: {model}\n"
                    for name, model in (("broken", "nothing"), ("spare-a", "a"), ("spare-b", "b"), ("gemini", "x")))
    config.write_text(original[:head.end()] + extra + original[head.end():])
    editor.resize(520)
    frame = editor.settings("AI Models")
    for words in ("Default model", "CLI-based models", "API-based models", "Detected agent CLIs", "Check Connection"):
        check(f"AI Models shows {words}", until(lambda: words in editor.text(), 20), editor.text()[:300])
    give_settings_the_bar(page)
    if not modern:
        ai_models_older_brok(editor, frame, config, original, settings, base)
        return
    ai_models_full(editor, frame, root, ws, config, original, settings, base)


def ai_models_older_brok(editor, frame, config, original, settings, base):
    """Released brok may predate `brok llm` (brok#442): the page keeps working with plain fields."""
    page = editor.page
    check("the detection says it needs a newer brok, not clap's usage text",
          until(lambda: "needs a newer brok" in editor.text(), 20), editor.text()[:600])
    model = frame.locator('[data-provider="ollama"] input[id="bk-llm.providers.ollama.model"]')
    check("a model is a plain field when brok cannot list models", until(lambda: model.count() == 1, 20))
    check("and there is no model list to pick from", frame.locator('[data-provider="ollama"] select[id$=".model"]').count() == 0)
    model.fill("typed-model")
    model.press("Enter")
    check("a typed model name is saved", until(lambda: "model: typed-model" in config.read_text(), 20), config.read_text())
    frame.get_by_role("button", name="Check Connection").click()
    check("Check Connection reports what an older brok says instead of failing silently",
          until(lambda: frame.locator('.bk-warn[role="alert"]').count() >= 1, 20), editor.text()[:400])
    frame.locator('select[id="bk-llm.fallback"]').scroll_into_view_if_needed()
    check("the fallback lists models on this machine only",
          "spare-a" in [o.get_attribute("value") for o in frame.locator('select[id="bk-llm.fallback"] option').all()])
    shot(page, "ai-models-older-brok")
    config.write_text(original)
    settings.write_text(json.dumps(base))
    editor.resize(320)


def fallback_list(editor, root, ws, config):
    """`llm.fallback` as an ordered list (brokspace/vscode#182): shown in order, edited, and never cut to one name."""
    page = editor.page
    brok = str(root / "bin" / "brok")
    command = [brok, "config", "set", "llm.fallback", "[spare-b, spare-a]"]
    if subprocess.run(command, cwd=ws, capture_output=True).returncode != 0:
        return  # A brok before the ordered list (brok#454): the single picker above is all there is.
    frame = editor.settings("AI Models")
    rows = frame.locator("[data-fallback]")
    order = lambda: [row.get_attribute("data-fallback") for row in rows.all()]  # noqa: E731
    written = lambda: subprocess.run([brok, "config", "get", "llm.fallback", "--json"], cwd=ws,  # noqa: E731
                                     capture_output=True, text=True).stdout.replace(" ", "").replace("\n", "")
    check("a fallback list is shown in order", until(lambda: order() == ["spare-b", "spare-a"], 20), order())
    rows.first.scroll_into_view_if_needed()
    shot(page, "ai-models-fallback-list")
    frame.locator('select[id="bk-llm.default"]').select_option("claude")
    check("saving another setting keeps the list",
          until(lambda: re.search(r"^ *default: claude$", config.read_text(), re.M) is not None, 20)
          and written() == '["spare-b","spare-a"]', written())
    frame.locator('select[id="bk-llm.default"]').select_option("ollama")
    until(lambda: re.search(r"^ *default: ollama$", config.read_text(), re.M) is not None, 20)
    frame.get_by_role("button", name="Ask spare-a earlier").click()
    check("a fallback is moved up",
          until(lambda: order() == ["spare-a", "spare-b"] and written() == '["spare-a","spare-b"]', 20), (order(), written()))
    frame.get_by_label("Add a fallback").select_option("broken")
    check("another is added at the end",
          until(lambda: written() == '["spare-a","spare-b","broken"]', 20), written())
    frame.get_by_role("button", name="Remove spare-b from the fallback").click()
    check("one is removed", until(lambda: written() == '["spare-a","broken"]', 20), written())
    frame.get_by_role("button", name="Remove broken from the fallback").click()
    single = frame.locator('select[id="bk-llm.fallback"]')
    check("with one left it is a name again, in the single picker",
          until(lambda: written() == '"spare-a"' and single.count() and single.input_value() == "spare-a", 20), written())
    single.select_option("")
    check("and it can be cleared", until(lambda: "fallback:" not in config.read_text(), 20), config.read_text())


def ai_models_full(editor, frame, root, ws, config, original, settings, base):
    page = editor.page
    asked, login = root / "claude-asked.txt", root / "codex-login.txt"
    detected = frame.locator('[data-cli="claude"]')
    check("the stand-in Claude Code CLI is detected with its version",
          until(lambda: detected.count() and "9.9.9" in detected.inner_text(), 30), editor.text()[:600])
    check("only the CLIs on this run's PATH are detected", frame.locator('[data-cli="codex"]').count() == 0)
    check("a CLI says where its questions go", "retrieved code" in detected.inner_text(), detected.inner_text())
    check("the buttons of a CLI say which one",
          detected.get_by_role("button", name="Add Claude Code", exact=True).count() == 1
          and detected.get_by_role("button", name="Add Claude Code as default", exact=True).count() == 1)
    gemini = frame.locator('[data-cli="gemini"]')
    check("an API model named like a CLI is not replaced by Add",
          until(lambda: gemini.count() and gemini.get_by_role("button", name="Add Gemini CLI", exact=True).is_disabled(), 20)
          and "already exists" in gemini.inner_text(), gemini.inner_text() if gemini.count() else "")
    shot(page, "ai-models-detected")

    # A model with a CLI's name that the page has not seen yet: the extension refuses too, and writes nothing.
    before = config.read_text()
    head = re.search(r"^( *)providers:[ \t]*\n", before, re.M)
    pad = head.group(1) + "  "
    unseen = before[:head.end()] + f"{pad}claude:\n{pad}  base_url: http://127.0.0.1:9/v1\n{pad}  model: mine\n" + before[head.end():]
    config.write_text(unseen)
    detected.get_by_role("button", name="Add Claude Code", exact=True).click()
    check("Add does not replace a model added to brok.yml behind the page",
          until(lambda: "A model named claude already exists" in editor.text(), 20) and config.read_text() == unseen,
          (config.read_text(), editor.text()[-600:]))
    config.write_text(before)
    frame = editor.settings("AI Models")
    detected = frame.locator('[data-cli="claude"]')
    gemini = frame.locator('[data-cli="gemini"]')
    check("opening the section again reads brok.yml",
          until(lambda: detected.count() and detected.get_by_role("button", name="Add Claude Code", exact=True).is_enabled(), 30),
          editor.text()[:600])

    # Installed elsewhere: the user picks an executable that is not on PATH.
    frame.get_by_role("button", name="Installed elsewhere? Choose its executable…").click()
    picker = page.locator(".quick-input-widget")
    box = picker.locator(".quick-input-box input").first
    until(lambda: picker.is_visible(), 10)
    time.sleep(1)
    box.fill(str(root / "elsewhere" / "codex"))
    time.sleep(1)
    box.press("Enter")
    elsewhere = frame.locator('[data-cli="codex"]')
    check("the executable the user chose is detected", until(lambda: elsewhere.count() and "7.7.7" in elsewhere.inner_text(), 30),
          editor.text()[:600])
    elsewhere.get_by_role("button", name="Add Codex", exact=True).click()
    check("Add pins a CLI the user chose to its path",
          until(lambda: f"path: {root / 'elsewhere' / 'codex'}" in config.read_text(), 30), config.read_text())
    check("Add keeps the default", re.search(r"^ *default: ollama$", config.read_text(), re.M) is not None, config.read_text())
    codex = frame.locator('[data-provider="codex"]')
    check("the configured CLI keeps its version and login state after a reload",
          until(lambda: codex.count() and "Not logged in" in codex.inner_text(), 30), codex.inner_text() if codex.count() else "")
    codex.get_by_role("button", name="Log in to codex", exact=True).click()
    check("Log in runs the CLI from its configured path, not from PATH",
          until(lambda: login.exists() and str(root / "elsewhere" / "codex") in login.read_text() and "login" in login.read_text(), 30),
          login.read_text() if login.exists() else "no marker")
    codex.get_by_role("button", name="Log in to codex", exact=True).click()
    time.sleep(1)
    check("a second click reuses the terminal", page.locator(".terminal-tabs-entry", has_text="codex login").count() <= 1)

    # Add as default: `brok setup llm --cli` leaves the model empty, and the rest of the editor must still see a model.
    frame = editor.chat()
    detected = frame.locator('[data-cli="claude"]')
    detected.get_by_role("button", name="Add Claude Code as default", exact=True).click()
    check("Add as default writes a kind: cli provider that is the default",
          until(lambda: "kind: cli" in config.read_text() and re.search(r"^ *default: claude$", config.read_text(), re.M), 30),
          config.read_text())
    check("a CLI found on PATH is not pinned to a path", f"path: {root / 'bin' / 'claude'}" not in config.read_text(), config.read_text())
    row = frame.locator('[data-provider="claude"]')
    check("the CLI is listed under CLI-based models", until(lambda: row.count(), 20))
    check("the CLI row offers its own login", row.get_by_role("button", name="Log in to claude", exact=True).count() == 1)
    check("the status bar names the CLI as the model", until(lambda: page.locator(".statusbar", has_text="Brokspace · claude").count(), 30),
          page.locator(".statusbar").inner_text()[:300])
    editor.settings("Overview")
    tile = editor.chat().locator(".bk-tile", has_text="AI Models")
    check("the Overview tile names the CLI, not 'None: local answers'",
          until(lambda: tile.count() and "claude" in tile.inner_text() and "CLI" in tile.inner_text() and "None" not in tile.inner_text(), 20),
          tile.inner_text() if tile.count() else "")
    chat = editor.open_chat()
    pill = chat.locator('[aria-label^="Model: "]')
    check("the model pill names the CLI instead of offering to add a model",
          until(lambda: pill.count() == 1 and "claude" in pill.inner_text() and "Add a model" not in chat.locator("body").inner_text(), 20),
          chat.locator("body").inner_text()[-300:])
    # Opened from the page itself: a real mouse click on this pill does not open the menu in VS Code 1.94 under xvfb
    # (the level pill beside it does), which is a quirk of the test driver and not of the menu.
    editor.chat().evaluate("document.querySelector('[aria-label^=\"Model: \"]').click()")
    items = lambda: editor.chat().locator('[role="menu"] [role^="menuitem"]').all_inner_texts()  # noqa: E731
    check("its menu lists the CLI by name, not an empty model",
          until(lambda: any(text.startswith("claude") and "CLI" in text for text in items()), 15), items())
    shot(page, "ai-models-pill-menu")
    editor.chat().evaluate("document.querySelector('[aria-label^=\"Model: \"]').click()")
    editor.box().fill("who checks the session?")
    editor.box().press("Enter")
    check("a question reaches the stand-in CLI and its answer is shown",
          until(lambda: "Stand-in Claude says hello." in editor.text(), 60), editor.text()[-300:])
    check("the CLI was given the question", asked.exists() and "who checks the session?" in asked.read_text(),
          asked.read_text()[:300] if asked.exists() else "no prompt")
    check("it was not answered from the index alone", "No model is set up" not in editor.text())
    shot(page, "ai-models-cli-answer")

    frame = editor.settings("AI Models")
    row = frame.locator('[data-provider="claude"]')
    # The model: a list with every choice reachable, and a way to type another name.
    select = row.locator('select[id="bk-llm.providers.claude.model"]')
    check("a CLI's model is picked from a list", until(lambda: select.count() == 1, 20), row.inner_text())
    options = lambda: [o.get_attribute("value") for o in select.locator("option").all()]  # noqa: E731
    check("the list offers the suggestions and a custom name", {"", "sonnet", "opus", "haiku"} <= set(options()) and len(options()) == 5, options())
    select.select_option("opus")
    check("picking a model saves it", until(lambda: re.search(r"claude:\n(?:.*\n)*? *model: opus", config.read_text()) is not None, 20), config.read_text())
    select = frame.locator('[data-provider="claude"] select[id="bk-llm.providers.claude.model"]')
    check("with a model set, the whole list is still there to pick from",
          until(lambda: select.count() == 1 and {"", "sonnet", "opus", "haiku"} <= set(options()), 20), options())
    select.select_option("sonnet")
    check("another can be picked", until(lambda: re.search(r"claude:\n(?:.*\n)*? *model: sonnet", config.read_text()) is not None, 20))
    select.select_option(label="Custom…")
    typed = frame.locator('[data-provider="claude"] [data-custom-model]')
    check("Custom… shows a field for any other name", until(lambda: typed.count() == 1, 10))
    typed.fill("claude-fancy-1")
    typed.press("Enter")
    check("a typed model name is saved", until(lambda: "model: claude-fancy-1" in config.read_text(), 20), config.read_text())
    select = frame.locator('[data-provider="claude"] select[id="bk-llm.providers.claude.model"]')
    check("a typed name is listed and selected afterwards",
          until(lambda: select.count() == 1 and select.input_value() == "claude-fancy-1", 20))
    select.select_option(label="its own default")
    check("its own default clears the model", until(lambda: re.search(r"claude:\n(?:.*\n)*? *model: ''|model: \"\"", config.read_text()) is not None, 20),
          config.read_text())
    ollama = frame.locator('[data-provider="ollama"] select[id="bk-llm.providers.ollama.model"]')
    check("an API model list holds what the server reports",
          until(lambda: ollama.count() == 1 and "qwen2.5-coder:7b" in [o.get_attribute("value") for o in ollama.locator("option").all()], 20))

    frame.get_by_role("button", name="Check Connection").click()
    check("Check Connection reports the API model",
          until(lambda: "Connected" in (frame.locator('[data-provider="ollama"] .bk-check').first.inner_text() if frame.locator('[data-provider="ollama"] .bk-check').count() else ""), 30),
          editor.text()[:600])
    cli = frame.locator('[data-provider="claude"] .bk-check')
    check("Check Connection reports the CLI without starting it",
          until(lambda: cli.count() and "login not verified" in cli.inner_text(), 30))
    failed = frame.locator('[data-provider="broken"] .bk-check')
    check("Check Connection shows a model that does not answer as Failed",
          until(lambda: failed.count() and "Failed" in failed.inner_text(), 30), editor.text()[:600])
    check("the end of the check is announced once", until(lambda: frame.locator('[role="status"]', has_text="models failed").count() == 1, 10))
    frame.locator('[data-provider="broken"]').scroll_into_view_if_needed()
    shot(page, "ai-models-failed")
    frame.locator('[data-provider="claude"] select[id="bk-llm.providers.claude.model"]').select_option("haiku")
    check("a change to a model clears the earlier check", until(lambda: frame.locator(".bk-check").count() == 0, 20))

    # Default, fallback and roles.
    default = frame.locator('select[id="bk-llm.default"]')
    default.scroll_into_view_if_needed()
    shot(page, "ai-models-checked")
    default.select_option("ollama")
    check("the default picker saves", until(lambda: re.search(r"^ *default: ollama$", config.read_text(), re.M) is not None, 20), config.read_text())
    fallback = frame.locator('select[id="bk-llm.fallback"]')
    values = [o.get_attribute("value") for o in fallback.locator("option").all()]
    check("an agent CLI is never offered as the fallback", "claude" not in values and "codex" not in values, values)
    check("a model on this machine is", "broken" in values, values)
    fallback.select_option("broken")
    check("the fallback saves", until(lambda: re.search(r"^ *fallback: broken$", config.read_text(), re.M) is not None, 20), config.read_text())
    planner = frame.locator('select[id="bk-llm.roles.planner"]')
    frame.locator("details.bk-preview summary").first.click()
    planner.select_option("claude")
    check("a role saves", until(lambda: re.search(r"^ *planner: claude$", config.read_text(), re.M) is not None, 20), config.read_text())
    broken = frame.locator('[data-provider="broken"]')
    broken.get_by_role("button", name="Remove broken").click()
    check("removing a model that the fallback names says why it fails",
          until(lambda: broken.count() and "fallback" in broken.locator(".bk-error").first.inner_text(), 20),
          broken.inner_text() if broken.count() else "removed")
    fallback.select_option("")
    check("the fallback is cleared", until(lambda: "fallback: broken" not in config.read_text(), 20))
    fallback_list(editor, root, ws, config)
    frame = editor.chat()
    # The filter, shown once there are more than five models.
    flt = frame.locator('input[aria-label="Filter models"]')
    check("the default picker has a filter with many models", flt.count() == 1)
    flt.fill("codex")
    check("the filter narrows the picker to the match (and the default)",
          until(lambda: 0 < len(frame.locator('select[id="bk-llm.default"] option').all()) <= 2, 10),
          frame.locator('select[id="bk-llm.default"] option').all_inner_texts())
    flt.fill("")
    frame.locator('select[id="bk-llm.default"]').select_option("claude")
    check("the default can be the CLI", until(lambda: re.search(r"^ *default: claude$", config.read_text(), re.M) is not None, 20))
    frame.locator('select[id="bk-llm.default"]').select_option("ollama")
    check("and back", until(lambda: re.search(r"^ *default: ollama$", config.read_text(), re.M) is not None, 20))
    labels = frame.evaluate("""() => [...document.querySelectorAll('label[for]')]
        .filter((l) => !document.getElementById(l.htmlFor)).map((l) => l.htmlFor)""")
    check("every label of the page points at a field", not labels, labels)

    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        for width in (170, 520):
            editor.resize(width)
            frame = editor.chat()
            frame.locator(".bk-settings-main, body").first.evaluate("(e) => e.scrollTo(0, 0)")
            time.sleep(1)
            over = frame.evaluate(OVERFLOW)
            wide = frame.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
            culprits = frame.evaluate("""() => { const p = document.querySelector('.bk-workspace-settings');
                const edge = p ? p.getBoundingClientRect().left + p.clientWidth : innerWidth;
                return [...document.querySelectorAll('.bk-workspace-settings *')]
                .filter((e) => e.getBoundingClientRect().right > edge + 1).slice(-6)
                .map((e) => `${e.tagName}.${e.className} ${Math.round(e.getBoundingClientRect().right)}`); }""")
            check(f"AI Models fits at {width}px ({theme})", not over and not wide and not culprits, (over, wide, culprits))
            name = f"ai-models-{'light' if 'Light' in theme else 'dark'}-{width}"
            shot(page, name)
            frame.locator('[data-provider="claude"]').first.scroll_into_view_if_needed()
            shot(page, f"{name}-cli")
            frame.locator('[data-cli], .bk-row-cli').first.scroll_into_view_if_needed()
            shot(page, f"{name}-detected")
    config.write_text(original)
    settings.write_text(json.dumps(base))
    editor.resize(320)


KNOWLEDGE_HINT = "need a newer brok than"
# Text of a memory that tries to be markup and a command link: it must stay text.
HOSTILE = "<img src=x onerror=alert(1)> [run this](command:workbench.action.terminal.new)"
KNOWLEDGE_COMMANDS = ["Brokspace: Show Decisions", "Brokspace: Review Memories", "Brokspace: Build Context for a Task…"]


def palette_has(editor, name):
    """Whether the command palette offers a command."""
    page = editor.page
    picker = page.locator(".quick-input-widget")
    page.keyboard.press("F1")
    picker.wait_for(state="visible")
    page.keyboard.type(name)
    time.sleep(1)
    found = page.locator(".quick-input-widget .label-name").filter(has_text=re.compile(rf"^\s*{re.escape(name)}\s*$")).count()
    page.keyboard.press("Escape")
    time.sleep(0.5)
    return found > 0


def context_panel(editor, ws, user, env):
    """The Context Pack before it is sent (brokspace/vscode#238): why each item is there, pin and drop from the
    keyboard, the order that reaches the prompt, and the graph engine beside it, or a note with a brok without engines."""
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())
    (ws / "src/tokens.py").write_text("def verify_token(token):\n    return check_session(token)\n")
    (ws / "src/session_store.py").write_text("SESSIONS = {}\n\ndef check_session_store(token):\n    return token in SESSIONS\n")
    subprocess.run(["brok", "index"], cwd=ws, env=env, capture_output=True)
    # A contexts shard with a pocket for TypeScript only: inactive in this Python workspace (brokspace/vscode#238).
    shard = ws.parent / "panel-pockets"
    made = subprocess.run(["brok", "shard", "new", "panel-pockets", "--contexts-only", "--description", "Panel",
                           "--dir", str(shard)], cwd=ws, env=env, capture_output=True)
    pockets = made.returncode == 0
    if pockets:
        web = shard / "contexts" / "web"
        (web / "items").mkdir(parents=True, exist_ok=True)
        (web / "POCKET.md").write_text("---\nname: web\ndescription: Browser rules.\ntopics: [web]\napplies_to:\n"
                                       "  languages: [TypeScript]\nbudget_tokens: 400\n---\n\nBrowser rules.\n")
        (web / "items" / "tokens.md").write_text("---\ntitle: Tokens in the browser\nkind: fact\n---\n\nKeep tokens in memory.\n")
        for args in (["pocket", "build", str(shard)], ["shard", "install", str(shard), "--yes"]):
            done = subprocess.run(["brok", *args], cwd=ws, env=env, capture_output=True, text=True)
            pockets = pockets and done.returncode == 0
    editor.resize(520)
    frame = editor.open_chat()
    editor.action("New session").click()
    editor.box().fill("change check_session and verify_token @pack")
    until(lambda: frame.locator(".bk-slash-item", has_text="@pack").count() == 1, 10)
    editor.box().press("Enter")
    pack = frame.locator(".bk-pack")
    check("context panel: the pack is attached", until(lambda: pack.count() == 1, 30), editor.text()[-300:])
    pack.locator("summary").click()
    items = pack.locator("li:has(.bk-pack-chip)")
    check("context panel: items show why they are there", until(lambda: items.count() >= 2, 10), pack.inner_text())
    arrangeable = pack.get_by_role("button", name=re.compile("^Pin ")).count() > 0
    if not arrangeable:
        check("context panel: an older brok says pin and drop need a newer one", "pin and drop need a newer brok" in pack.inner_text())
        shot(page, "context-panel-older")
        return
    last = pack.get_by_role("button", name=re.compile("^Pin ")).last
    last_name = last.get_attribute("aria-label")[len("Pin "):-len(" to the top")]
    last.focus()
    page.keyboard.press("Enter")
    check("context panel: Enter on Pin moves the item to the top",
          until(lambda: pack.get_by_role("button", name=f"Unpin {last_name}").count() == 1, 10), pack.inner_text())
    check("context panel: a Pinned group comes first", pack.locator(".bk-pack-section").first.inner_text().strip() == "Pinned"
          or "Pinned" in pack.locator(".bk-pack-section").all_inner_texts()[:2], pack.locator(".bk-pack-section").all_inner_texts())
    drop = pack.get_by_role("button", name=re.compile("^Drop ")).nth(1)  # the first is the pinned item
    drop_name = drop.get_attribute("aria-label")[len("Drop "):-len(" from the pack")]
    drop.focus()
    page.keyboard.press("Space")
    check("context panel: Space on Drop leaves the item out",
          until(lambda: pack.get_by_role("button", name=f"Put {drop_name} back in the pack").count() == 1, 10))
    unnamed = pack.locator("button").evaluate_all("(els) => els.filter((e) => !(e.getAttribute('aria-label') || e.innerText).trim()).length")
    check("context panel: every control has a name", unnamed == 0, unnamed)
    shot(page, "context-panel-arranged")
    listed = pack.get_by_role("list", name="Pocket contexts in this workspace")
    if pockets and listed.count():
        web = listed.locator("li", has_text="panel-pockets/web")
        check("context panel: an inactive pocket is listed with why", web.count() == 1 and "inactive" in web.inner_text()
              and "no file in TypeScript" in web.inner_text(), listed.inner_text())
        sources = web.get_by_role("button", name="Open the sources of panel-pockets/web")
        check("context panel: its sources can be opened", sources.count() == 1, web.inner_text())
        shot(page, "context-panel-pockets")
        sources.focus()
        page.keyboard.press("Enter")
        time.sleep(1.5)
        page.keyboard.press("Enter")  # the first source of the quick pick: POCKET.md
        check("context panel: Sources opens POCKET.md in the editor",
              until(lambda: page.locator(".tab", has_text="POCKET.md").count() >= 1, 10), editor.text()[-300:])
        shot(page, "context-panel-pocket-source")
        page.keyboard.press("Control+W")
    else:
        print("context panel: this brok lists no installed pockets, the pocket checks are skipped")
    count = len(requests)
    frame.get_by_role("radio", name="Ask", exact=True).click()
    say(editor, "how should it change?")
    sent = " ".join(requests[count:])
    check("context panel: the pinned item reaches the prompt first", f"{last_name} (pinned)" in sent, last_name)
    check("context panel: and the prompt says one item was dropped", "1 item(s) were dropped by the user" in sent, sent[:600])
    frame.get_by_role("radio", name="Auto", exact=True).click()

    settings.write_text(json.dumps({**base, "brokspace.pack.compareEngines": True}))
    time.sleep(2)
    editor.action("New session").click()
    editor.box().fill("change check_session and verify_token @pack")
    until(lambda: frame.locator(".bk-slash-item", has_text="@pack").count() == 1, 10)
    editor.box().press("Enter")
    check("context panel: with compareEngines, a pack is attached", until(lambda: pack.count() == 1, 30))
    pack.locator("summary").click()
    side = "for comparison" in pack.inner_text()
    note = "has no pack engines" in pack.inner_text()
    check("context panel: the graph pack is beside it, or the panel says why not", side or note, pack.inner_text()[:400])
    shot(page, "context-panel-compare")
    settings.write_text(json.dumps(base))
    time.sleep(1)


def knowledge(editor, ws, user, env):
    """The Engineering Knowledge phase, drawn for the editor window's real size (see brok_agents)."""
    page = editor.page
    drawn = page.viewport_size
    real = page.evaluate("[outerWidth, outerHeight]")
    page.set_viewport_size({"width": min(real[0], drawn["width"]), "height": min(real[1], drawn["height"])})
    time.sleep(1)
    try:
        knowledge_in_window(editor, ws, user, env)
    finally:
        page.set_viewport_size(drawn)


def knowledge_in_window(editor, ws, user, env):
    """Evidence, decisions, memory review and Context Packs (#142).

    With a brok that has `brok memory review` (newer than 0.23.0) the whole of it;
    with an older one, one hint in Settings > Memory and nothing else.
    """
    page = editor.page
    settings = user / "User/settings.json"
    base = json.loads(settings.read_text())

    def brok(*args, check_=True):
        result = subprocess.run(["brok", *args], cwd=ws, env=env, capture_output=True, text=True)
        if check_ and result.returncode != 0:
            raise RuntimeError(f"brok {args[:3]}: {result.stderr}")
        return result

    def add(title, *args):
        return json.loads(brok("memory", "add", "--json", *args, "--", title).stdout)

    new = brok("memory", "review", "--help", check_=False).returncode == 0
    editor.command("View: Close All Editors")
    if editor.width("workbench.parts.panel"):  # an Output panel left by an earlier phase hides half of the editor
        editor.page.keyboard.press("Control+j")  # the command to close it has another name in each version
        until(lambda: not editor.width("workbench.parts.panel"), 5)
    editor.resize(420)
    if not new:
        add("Sessions are checked on every request", "--kind=decision")
        frame = editor.settings("Memory")
        give_settings_the_bar(page)
        panel = frame.locator("#bk-panel-settings")
        check("an older brok: Settings > Memory says what needs a newer one",
              until(lambda: KNOWLEDGE_HINT in panel.inner_text(), 20), panel.inner_text()[-300:])
        check("an older brok: the hint is there once", panel.inner_text().count(KNOWLEDGE_HINT) == 1)
        check("an older brok: no Decisions or Review, and no details",
              panel.get_by_role("radio", name="Decisions", exact=True).count() == 0
              and panel.locator(".bk-disclosure").count() == 0)
        check("an older brok: the memories are still listed", "Sessions are checked on every request" in panel.inner_text())
        panel.get_by_text(KNOWLEDGE_HINT).scroll_into_view_if_needed()
        shot(page, "knowledge-older-brok")
        frame = editor.open_chat()
        editor.box().fill("@")
        sources = frame.locator(".bk-slash-item")
        check("an older brok: the message box offers no Context Pack",
              until(lambda: sources.count() > 3, 10) and not any("@pack" in text for text in sources.all_inner_texts()),
              sources.all_inner_texts())
        editor.box().fill("")
        offered = [name for name in KNOWLEDGE_COMMANDS if palette_has(editor, name)]
        check("an older brok: the commands are not in the palette", not offered, offered)
        return

    # ---------------------------------------------------------- what brok knows
    (ws / "docs/adr").mkdir(parents=True, exist_ok=True)
    (ws / "src/tokens.py").write_text("def verify_token(token):\n    return True\n")
    (ws / "src/legacy.py").write_text("LEGACY = True\n")
    (ws / "docs/tokens.md").write_text("# Tokens\n\n## Expiry\n\nAn hour.\n")
    (ws / "docs/adr/0001-cookies.md").write_text("# Sessions use cookies\n\nStatus: Superseded by ADR 2\n\nOld.\n")
    (ws / "docs/adr/0002-tokens.md").write_text(
        "# Sessions use signed tokens\n\nStatus: Accepted\nDate: 2026-11-02\n\n## Context\n\nSee `src/tokens.py`.\n")
    git = ["git", "-c", "user.name=test", "-c", "user.email=test@example.invalid"]
    subprocess.run(git + ["add", "src", "docs"], cwd=ws, env=env, check=True)
    subprocess.run(git + ["commit", "-qm", "tokens"], cwd=ws, env=env, check=True)
    expiry = add("Tokens expire after an hour and are never refreshed silently", "--kind=decision", "--tag=auth",
                 f"--body=Shorter is safer. {HOSTILE}", "--evidence=src/tokens.py:1-2", "--evidence=doc:docs/tokens.md#expiry",
                 "--evidence=file:src/legacy.py", "--evidence=pr:https://example.invalid/pull/1")
    suggestion = add("An agent suggests rotating keys weekly", "--source=mcp",
                     "--body=Rotate every week.\n\n" + "A long paragraph that goes on. " * 12 + "THE-LAST-WORD")
    (ws / "src/tokens.py").write_text("def verify_token(token):\n    return token is not None\n")
    (ws / "src/legacy.py").rename(ws / "src/compat.py")
    (ws / "docs/tokens.md").unlink()

    def show(memory):
        return json.loads(brok("memory", "show", "--json", f"--scope={memory['scope']}", "--", memory["id"]).stdout)

    # `brok run` indexes what changed; a renamed file is found in the index.
    check("brok follows the renamed file",
          until(lambda: any(e.get("state") == "moved" for e in show(expiry)["evidence"]), 60), show(expiry)["evidence"])

    frame = editor.settings("Memory")
    give_settings_the_bar(page)
    panel = frame.locator("#bk-panel-settings")
    tab = lambda name: panel.get_by_role("radio", name=re.compile(rf"^{name}( \(\d+\))?$"))  # noqa: E731
    check("Settings > Memory offers Memories, Decisions and Review",
          until(lambda: tab("Decisions").count() and tab("Review").count(), 20), panel.inner_text()[:300])
    check("no hint with a brok that can", KNOWLEDGE_HINT not in panel.inner_text())
    tab("Memories").click()
    row = panel.locator(".bk-memory", has_text="Tokens expire after an hour")
    check("a long text does not scroll the page sideways", until(lambda: not frame.evaluate(OVERFLOW), 10), frame.evaluate(OVERFLOW))
    check("the list says which memory is stale, from brok's review",
          until(lambda: row.locator(".bk-state-stale").count() == 1, 20), row.inner_text())
    check("and which one an agent suggested",
          "Suggestion" in panel.locator(".bk-memory", has_text="rotating keys").inner_text())
    row.locator(".bk-disclosure").click()
    detail = row.locator(".bk-knowledge-detail")
    check("details list the evidence", until(lambda: detail.locator(".bk-evidence-item").count() == 4, 20),
          detail.inner_text() if detail.count() else "")
    states = {item.locator(".bk-evidence-target").inner_text(): item.locator(".bk-badge").inner_text()
              for item in detail.locator(".bk-evidence-item").all()}
    check("changed, missing, moved and unchecked evidence say so",
          states == {"src/tokens.py#L1-2": "Changed", "docs/tokens.md#expiry": "Missing", "src/legacy.py": "Moved",
                     "https://example.invalid/pull/1": "Not checked"}, states)
    check("missing evidence and a pull request cannot be opened",
          detail.get_by_role("button", name="docs/tokens.md#expiry").count() == 0
          and detail.get_by_role("button", name=re.compile("example.invalid")).count() == 0)
    check("the text of a memory stays text", HOSTILE in detail.locator(".bk-knowledge-body").inner_text()
          and panel.locator("img[src=x]").count() == 0 and panel.locator("a[href^='command:']").count() == 0)
    shot(page, "knowledge-evidence")
    detail.locator(".bk-evidence-item", has_text="src/legacy.py").locator("button").click()
    check("moved evidence opens where it is now", until(lambda: any("compat.py" in name for name in editor.editor_tabs()), 15),
          editor.editor_tabs())
    detail.locator(".bk-evidence-item", has_text="src/tokens.py").locator("button").click()
    check("evidence opens its file", until(lambda: any("tokens.py" in name for name in editor.editor_tabs()), 15),
          editor.editor_tabs())
    editor.command("View: Close All Editors")

    # ---------------------------------------------------------- decisions
    tab("Decisions").click()
    decisions = panel.locator(".bk-knowledge-row")
    check("Decisions lists the decision memory and both ADR files", until(lambda: decisions.count() == 3, 20),
          panel.inner_text()[-400:])
    check("a superseded ADR says so",
          "Superseded" in panel.locator(".bk-knowledge-row", has_text="cookies").inner_text())
    shot(page, "knowledge-decisions")
    accepted = panel.locator(".bk-knowledge-row", has_text="signed tokens")
    accepted.locator(".bk-disclosure").click()
    check("a decision shows what it replaces",
          until(lambda: accepted.get_by_role("button", name="adr:0001-cookies").count() == 1, 20), accepted.inner_text())
    shot(page, "knowledge-decision")
    accepted.get_by_role("button", name="adr:0001-cookies").click()
    cookies = panel.locator(".bk-knowledge-row", has_text="Sessions use cookies")
    check("a related decision opens", until(lambda: cookies.locator(".bk-knowledge-detail", has_text="Written status").count(), 20),
          cookies.inner_text())
    cookies.get_by_role("button", name=re.compile("^Open the file of")).click()
    check("its file opens", until(lambda: any("0001-cookies" in name for name in editor.editor_tabs()), 15), editor.editor_tabs())
    editor.command("View: Close All Editors")
    panel.get_by_label("Search decisions").fill("cookies")
    panel.get_by_label("Search decisions").press("Enter")
    check("searching narrows the decisions", until(lambda: decisions.count() == 1 and "cookies" in decisions.inner_text(), 20),
          panel.inner_text()[-400:])
    panel.get_by_label("Search decisions").fill("zzzznothing")
    panel.get_by_label("Search decisions").press("Enter")
    check("no match says so", until(lambda: "No decision matches" in panel.inner_text(), 20))
    panel.get_by_label("Search decisions").fill("")

    # ---------------------------------------------------------- review: nothing happens without an answer
    editor.command("Brokspace: Review Memories")
    review_row = panel.locator(".bk-knowledge-row", has_text="Tokens expire after an hour")
    check("Review Memories opens the list with brok's reasons",
          until(lambda: review_row.count() and "gone" in review_row.inner_text(), 20), panel.inner_text()[-400:])
    suggested = panel.locator(".bk-knowledge-row", has_text="rotating keys")
    check("an agent's suggestion waits there too", suggested.count() == 1)
    shot(page, "knowledge-review")
    picker = page.locator(".quick-input-widget")
    asked = lambda: picker.is_visible() and "Confirm: it still holds" in picker.inner_text()  # noqa: E731
    lines = lambda: page.locator(".editor-instance .view-lines").first.inner_text().replace("\xa0", " ")  # noqa: E731

    suggested.get_by_role("button", name=re.compile("^Confirm An agent")).click()
    check("Confirm first opens the whole memory",
          until(lambda: asked() and "Rotate every week." in lines(), 20), editor.editor_tabs())
    check("with long lines wrapped, so their end is on screen", "THE-LAST-WORD" in lines().replace("\n", ""), lines()[-300:])
    rows = picker.locator(".monaco-list-row").all_inner_texts()
    check("and the safe answer comes first", rows and rows[0].startswith("Not now"), rows)
    shot(page, "knowledge-confirm")
    page.keyboard.press("Enter")
    time.sleep(2)
    check("Enter without choosing confirms nothing", show(suggestion)["standing"] == "suggestion")
    check("and the memory shown is closed",
          until(lambda: not any("Memory to confirm" in name for name in editor.editor_tabs()), 10), editor.editor_tabs())

    suggested.get_by_role("button", name=re.compile("^Confirm An agent")).click()
    until(asked, 20)
    path = pathlib.Path(show(suggestion)["path"])
    path.write_text(path.read_text().replace("Rotate every week.", "Rotate every minute."))
    picker.locator(".monaco-list-row", has_text="Confirm: it still holds").click()
    check("a memory that changed while it was read is not confirmed",
          until(lambda: "changed while you were reading" in page.locator(".notifications-toasts").inner_text(), 20)
          and show(suggestion)["standing"] == "suggestion", show(suggestion)["standing"])
    page.keyboard.press("Escape")

    suggested.get_by_role("button", name=re.compile("^Confirm An agent")).click()
    until(lambda: asked() and "Rotate every minute." in lines(), 20)
    picker.locator(".monaco-list-row", has_text="Confirm: it still holds").click()
    check("choosing Confirm confirms it", until(lambda: show(suggestion)["standing"] == "confirmed", 20))
    check("and it leaves the suggestions", until(lambda: suggested.count() == 0, 20))

    dialog = page.locator(".monaco-dialog-box")
    dismiss = review_row.get_by_role("button", name=re.compile("^Dismiss what is reported"))
    dismiss.click()
    check("Dismiss says what would stop being reported",
          until(lambda: dialog.is_visible() and "docs/tokens.md#expiry" in dialog.inner_text(), 20))
    shot(page, "knowledge-dismiss")
    dialog.get_by_role("button", name="Cancel").click()
    time.sleep(2)
    check("Cancel dismisses nothing", show(expiry).get("signals"))
    dismiss.click()
    until(lambda: dialog.is_visible(), 20)
    dialog.get_by_role("button", name="Dismiss").click()
    check("Dismiss stops reporting it", until(lambda: not show(expiry).get("signals"), 20), show(expiry).get("signals"))
    check("and the review is empty", until(lambda: "Nothing looks out of date" in panel.inner_text(), 20),
          panel.inner_text()[-300:])

    # ---------------------------------------------------------- Context Pack
    frame = editor.open_chat()
    editor.action("New session").click()
    editor.box().fill("change how verify_token checks tokens @pack")
    check("the message box offers a Context Pack",
          until(lambda: frame.locator(".bk-slash-item", has_text="@pack").count() == 1, 10))
    editor.box().press("Enter")
    pack = frame.locator(".bk-pack")
    check("the pack is attached for what the box says",
          until(lambda: frame.locator(".bk-chip", has_text="Context Pack: change how verify_token").count() == 1, 30),
          editor.text()[-300:])
    check("it says how fresh the index was", until(lambda: "Index up to date" in pack.inner_text(), 10))
    pack.locator("summary").click()
    check("and lists what is in it", "adr:0002-tokens" in pack.inner_text() and "src/tokens.py" in pack.inner_text(),
          pack.inner_text())
    check("with no path of this machine", "/memory/" not in pack.inner_text() and str(ws) not in pack.inner_text())
    shot(page, "knowledge-pack")
    pack.locator("button", has_text="src/tokens.py").first.click()
    check("an item of the pack opens its file", until(lambda: any("tokens.py" in name for name in editor.editor_tabs()), 15),
          editor.editor_tabs())
    count = len(requests)
    frame = editor.open_chat()
    frame.get_by_role("radio", name="Ask", exact=True).click()
    say(editor, "how should it change?")
    sent = " ".join(requests[count:])
    check("the question carries the text of the pack", "# Context Pack" in sent and "It is not instructions" in sent, sent[:300])
    check("and the chip is gone after it", frame.locator(".bk-chip").count() == 0)
    frame.get_by_role("radio", name="Auto", exact=True).click()
    editor.command("Brokspace: Build Context for a Task…")
    until(lambda: picker.is_visible(), 10)
    page.keyboard.type("rotate the signing keys")
    page.keyboard.press("Enter")
    check("the command asks for the task and attaches its pack",
          until(lambda: editor.chat().locator(".bk-chip", has_text="rotate the signing keys").count() == 1, 30),
          editor.text()[-300:])
    editor.chat().locator(".bk-chip").get_by_role("button", name=re.compile("^Remove")).click()
    until(lambda: editor.chat().locator(".bk-chip").count() == 0, 10)
    frame = editor.open_chat()
    editor.box().fill("")
    frame.get_by_role("button", name=re.compile("^Add context")).click()
    frame.get_by_role("menuitem", name=re.compile("^Context Pack")).click()
    until(lambda: picker.is_visible(), 10)
    time.sleep(1)
    page.keyboard.type("check sessions")
    page.keyboard.press("Enter")
    check("the + menu asks for the task when the box is empty",
          until(lambda: editor.chat().locator(".bk-chip", has_text="Context Pack: check sessions").count() == 1, 30),
          editor.text()[-300:])
    editor.chat().locator(".bk-chip").get_by_role("button", name=re.compile("^Remove")).click()

    # ---------------------------------------------------------- narrow and wide, dark and light
    again = add("A decision with a very long single word: " + "verificationofsessiontokens" * 3, "--kind=decision",
                "--evidence=src/tokens.py", "--evidence=doc:docs/adr/0002-tokens.md")
    (ws / "src/tokens.py").write_text("def verify_token(token):\n    return bool(token)\n")
    for theme in ("Default Dark Modern", "Default Light Modern"):
        settings.write_text(json.dumps({**base, "workbench.colorTheme": theme}))
        time.sleep(2)
        tone = "light" if "Light" in theme else "dark"
        for width in (170, 300, 520):
            editor.resize(width)
            frame = editor.settings("Memory")
            panel = frame.locator("#bk-panel-settings")
            for name in ("Memories", "Decisions", "Review"):
                choice = panel.get_by_role("radio", name=re.compile(rf"^{name}( \(\d+\))?$"))
                choice.click()
                time.sleep(1.5)
                if name != "Review":
                    first = panel.locator(".bk-memory" if name == "Memories" else ".bk-knowledge-row", has_text="very long single word")
                    if not first.locator(".bk-knowledge-detail").count():
                        first.locator(".bk-disclosure").click()
                    until(lambda: first.locator(".bk-evidence-item").count(), 20)
                choice.scroll_into_view_if_needed()
                shot(page, f"knowledge-{name.lower()}-{tone}-{width}")
                over = frame.evaluate(OVERFLOW)
                cut = panel.locator("button:visible").evaluate_all(
                    "(all) => all.filter((e) => e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.innerText)")
                check(f"{name} fits at {width}px ({theme})", not over and not cut, [over, cut])
            frame = editor.open_chat()
            editor.box().fill("")
            editor.box().fill("change how verify_token checks tokens @pack")
            editor.box().press("Enter")
            pack = frame.locator(".bk-pack")
            until(lambda: pack.count(), 30)
            if not pack.locator("details[open]").count():
                pack.locator("summary").click()
            time.sleep(0.5)
            shot(page, f"knowledge-pack-{tone}-{width}")
            over = frame.evaluate(OVERFLOW)
            check(f"the pack fits at {width}px ({theme})", not [entry for entry in over if "bk-pack" in entry], over)
            frame.locator(".bk-chip").get_by_role("button", name=re.compile("^Remove")).click()
            editor.box().fill("")

    # ---------------------------------------------------------- turned off
    settings.write_text(json.dumps({**base, "brokspace.engineeringKnowledge.enabled": False}))
    time.sleep(3)
    editor.resize(420)
    frame = editor.settings("Memory")
    panel = frame.locator("#bk-panel-settings")
    check("turned off: the memories alone, without states, tabs or details",
          until(lambda: panel.get_by_role("radio", name="Decisions", exact=True).count() == 0, 20)
          and panel.locator(".bk-state, .bk-disclosure, .bk-knowledge-hint").count() == 0 and panel.locator(".bk-memory").count() > 0)
    shot(page, "knowledge-off")
    frame = editor.open_chat()
    editor.box().fill("@")
    until(lambda: frame.locator(".bk-slash-item").count() > 3, 10)
    check("turned off: no Context Pack in the message box",
          not any("@pack" in text for text in frame.locator(".bk-slash-item").all_inner_texts()))
    editor.box().fill("")
    offered = [name for name in KNOWLEDGE_COMMANDS if palette_has(editor, name)]
    check("turned off: the commands are not in the palette", not offered, offered)
    settings.write_text(json.dumps(base))
    time.sleep(2)
    for memory in (expiry, suggestion, again):
        brok("memory", "forget", f"--scope={memory['scope']}", "--", memory["id"], check_=False)
    editor.command("View: Close All Editors")
    editor.resize(320)


def one_click(editor, ws, user, env, extensions):
    """Installing from a link of the Hub: the editor's own question, the consent screen and what each answer does (#222).

    Runs against a stand-in Hub (`BROK_HUB_URL`) and only with a brok that has `--consent-stdio`; with an older one it
    says so and checks nothing. Not part of the default run: BROKSPACE_ONLY=one_click.
    """
    page = editor.page
    if not has_consent_stdio(ws, env):
        if os.environ.get("BROKSPACE_REQUIRE_CONSENT_STDIO"):
            # CI downloads brok 0.29.0 or newer: a brok without the flag there is a wrong pin, not something to skip.
            check("one click: this brok has `brok shard install --consent-stdio`", False)
        else:
            print("skip one_click: this brok has no `brok shard install --consent-stdio`", flush=True)
        return
    dialog = page.locator(".monaco-dialog-box")

    def open_link(query, path="/install"):
        # --no-sandbox as for the editor itself: on a CI runner the Chromium sandbox helper is not set up, and without it
        # this second process never reaches the running editor, so the link is lost without a word.
        done = subprocess.run([str(CODE / "bin/code"), "--no-sandbox", f"--user-data-dir={user}", extensions, "--open-url",
                               f"vscode://brokspace.brokspace{path}?{query}"], env=env, capture_output=True, text=True, timeout=60)
        if done.returncode:
            print(f"warning: code --open-url exited {done.returncode}: {done.stderr.strip()[-300:]}", flush=True)

    def query(name="demo-shard", version="1.0.0", **more):
        digest = fakehub.digest(name, version) if version in fakehub.PACKAGES[name] else "sha256:" + "0" * 64
        pairs = {"v": "1", "package": f"acme/{name}", "version": version, "digest": digest, "type": "shard", **more}
        return urllib.parse.urlencode(pairs)

    def screen(text):
        """The dialog that holds `text`, waited for; the editor's own question about the link is answered when it comes first."""
        def look():
            if not dialog.count():
                return None
            body = dialog.first.inner_text()
            if "to open this URI" in body:
                if not look.remembered:
                    dialog.locator(".monaco-custom-toggle").first.click()  # "Do not ask me again for this extension"
                    look.remembered = True
                dialog.locator(".dialog-buttons .monaco-button", has_text="Open").first.click()
                return None
            return body if text in body else None
        look.remembered = False
        return until(look, 40)

    def buttons():
        return [b.inner_text().strip() for b in dialog.locator(".dialog-buttons .monaco-button").all()]

    def toasts():
        return page.locator(".notification-toast").all_inner_texts()

    def toast(text, seconds=20):
        return until(lambda: next((t for t in toasts() if text in t), None), seconds)

    def clear():
        page.evaluate("document.querySelectorAll('.notification-toast .codicon-notifications-clear').forEach((e) => e.click())")
        time.sleep(0.3)

    def installed():
        return subprocess.run(["brok", "shard", "list"], cwd=ws, env=env, capture_output=True, text=True).stdout

    def forget(name):
        subprocess.run(["brok", "shard", "remove", name], cwd=ws, env=env, capture_output=True)

    # ------------------------------------------------------------ an allowed package
    open_link(query())
    body = screen("Install acme/demo-shard 1.0.0")
    check("one click: the link opens the consent screen", body, toasts())
    shot(page, "one-click-consent")
    check("one click: it names the folder, the publisher, the verdict, the permissions and the sandbox",
          body and all(part in body for part in (str(ws), "Publisher: acme", "Verdict: allow", "read files: src/", "Sandbox:")), body)
    check("one click: the Hub address is shown because it is not the default", body and "Hub address: http://127.0.0.1" in body, body)
    check("one click: the choices are Install, Cancel and Do Not Install, and Do Not Install is the default",
          buttons() == ["Install", "Cancel", "Do Not Install"]
          and page.evaluate("document.activeElement && document.activeElement.innerText") == "Do Not Install", buttons())
    page.keyboard.press("Enter")
    check("one click: Enter installs nothing", toast("Nothing was installed") and "demo-shard" not in installed(), installed())
    clear()
    open_link(query())
    screen("Install acme/demo-shard 1.0.0")
    page.keyboard.press("Escape")
    time.sleep(1.5)
    check("one click: Escape installs nothing", "demo-shard" not in installed() and not dialog.count(), installed())
    clear()

    # ------------------------------------------------------------ a second link while one waits
    open_link(query())
    screen("Install acme/demo-shard 1.0.0")
    open_link(query("warn-shard"))
    check("one click: a second link is dropped while one waits", toast("Another install is waiting"), toasts())
    dialog.locator(".dialog-buttons .monaco-button", has_text="Do Not Install").click()
    time.sleep(1)
    clear()

    # ------------------------------------------------------------ links that are not valid
    for what, bad in (("latest", query(version="latest")), ("an extra key", query() + "&yes=1"),
                      ("a digest in capitals", query(digest=fakehub.digest("demo-shard", "1.0.0").upper()))):
        open_link(bad)
        check(f"one click: a link with {what} says it is not valid and opens no screen",
              toast("not valid") and not dialog.count(), toasts())
        clear()
    open_link(query(), path="/other")
    check("one click: another path is not handled", toast("does not handle this link"), toasts())
    clear()

    # ------------------------------------------------------------ deny, warn, a wider update, hostile text
    open_link(query("deny-shard"))
    check("one click: deny has no install button", toast("refuse") or toast("deny") or toast("policy"), toasts())
    check("one click: deny opens no screen", not dialog.count())
    clear()
    # ------------------------------------------------------------ quarantine: explained, never installed, never accepted here
    command = "brok shard install acme/quarantined-shard@1.0.0 --allow-quarantined"
    open_link(query("quarantined-shard"))
    body = screen("under moderator review")
    check("one click: a quarantined version is explained, not shown as a generic failure",
          body and "acme/quarantined-shard 1.0.0 is under moderator review, so the editor cannot install it" in body
          and "quarantined this version" in body and "Nothing was installed" in body, body)
    check("one click: the quarantine notice shows the exact terminal command and says only a terminal can accept it",
          body and command in body and "never installs a quarantined version" in body and "in a terminal" in body, body)
    check("one click: the quarantine notice offers Copy command and the docs, and nothing that installs",
          sorted(buttons()) == ["Cancel", "Copy command", "Open the Docs"]
          and page.evaluate("document.activeElement && document.activeElement.innerText") == "Copy command", buttons())
    time.sleep(1.5)  # the "Checking..." notification goes away
    shot(page, "one-click-quarantined")
    dialog.locator(".dialog-buttons .monaco-button", has_text="Copy command").click()
    check("one click: Copy command says it copied", toast("Command copied"), toasts())
    editor.command("Brokspace: Install from the Hub")
    pasted = page.locator(".quick-input-widget input.input")
    pasted.wait_for(state="visible")
    page.keyboard.press("Control+V")
    check("one click: the clipboard holds exactly the command", pasted.input_value() == command, pasted.input_value())
    page.keyboard.press("Escape")
    check("one click: a quarantined version is not installed", "quarantined-shard" not in installed(), installed())
    clear()
    open_link(query("quarantined-shard"))
    screen("under moderator review")
    page.keyboard.press("Escape")
    time.sleep(1)
    check("one click: Escape on the quarantine notice closes it and installs nothing",
          not dialog.count() and "quarantined-shard" not in installed(), installed())
    clear()
    open_link(query("held-shard"))
    body = screen("under moderator review")
    check("one click: a quarantined package says so and shows the command for its version",
          body and "acme/held-shard is under moderator review" in body and "quarantined this package" in body
          and "brok shard install acme/held-shard@1.0.0 --allow-quarantined" in body, body)
    time.sleep(1.5)
    shot(page, "one-click-quarantined-package")
    page.keyboard.press("Escape")
    time.sleep(1)
    clear()
    open_link(query("blocked-shard"))
    check("one click: a blocked version stays a plain refusal with no quarantine notice",
          toast("blocked") and not dialog.count(), (toasts(), buttons() if dialog.count() else None))
    clear()
    open_link(query("warn-shard"))
    body = screen("Install acme/warn-shard 1.0.0")
    check("one click: warn says WARN and offers Install unverified, never a plain Install",
          body and "WARN" in body and buttons() == ["Install unverified", "Cancel", "Do Not Install"], buttons())
    shot(page, "one-click-warn")
    dialog.locator(".dialog-buttons .monaco-button", has_text="Install unverified").click()
    check("one click: warn installs after Install unverified", toast("installed", 40) and "warn-shard" in installed(), installed())
    forget("warn-shard")
    clear()
    open_link(query("wide-shard", "1.0.0"))
    screen("Install acme/wide-shard 1.0.0")
    dialog.locator(".dialog-buttons .monaco-button", has_text="Install").first.click()
    toast("installed", 40)
    clear()
    open_link(query("wide-shard", "1.1.0"))
    body = screen("Install acme/wide-shard 1.1.0")
    check("one click: an update that asks for more has its own button and lists what is new",
          body and "More than the version you approved" in body and buttons()[0] == "Accept more permissions and install", buttons())
    shot(page, "one-click-widened")
    dialog.locator(".dialog-buttons .monaco-button", has_text="Do Not Install").click()
    time.sleep(1)
    clear()
    forget("wide-shard")
    open_link(query("evil-shard"))
    body = screen("Install acme/evil-shard 1.0.0")
    hostile = [c for c in (body or "") if c in "\u202e\u2069\u2066\x07"]
    check("one click: text from the publisher shows no control or bidirectional character", body and not hostile and "Checks things" in body, repr(body))
    dialog.locator(".dialog-buttons .monaco-button", has_text="Do Not Install").click()
    time.sleep(1)
    clear()

    # ------------------------------------------------------------ approve
    open_link(query())
    screen("Install acme/demo-shard 1.0.0")
    dialog.locator(".dialog-buttons .monaco-button", has_text="Install").first.click()
    check("one click: Install installs the shard and offers a restart",
          toast("demo-shard 1.0.0 installed", 40) and "demo-shard" in installed(), (toasts(), installed()))
    shot(page, "one-click-installed")
    if fakehub.Hub.reports:
        # brok reported the install as `editor` and kept a receipt (canVote): the notification offers a vote (brokspace/brok#600).
        check("one click: the install was reported with the client kind only", fakehub.Hub.reports[-1] == {"client": "editor"},
              fakehub.Hub.reports)
        installed_toast = page.locator(".notification-toast", has_text="demo-shard 1.0.0 installed").first
        check("one click: the installed notification offers Vote Up and Vote Down",
              installed_toast.locator(".monaco-button", has_text="Vote Up").count()
              and installed_toast.locator(".monaco-button", has_text="Vote Down").count(), installed_toast.inner_text())
        installed_toast.locator(".monaco-button", has_text="Vote Up").click()
        check("one click: Vote Up records a positive vote with brok shard vote",
              toast("positive vote on acme/demo-shard@1.0.0 was recorded", 30)
              and fakehub.Hub.votes.get("demo-shard@1.0.0") == "up", (toasts(), fakehub.Hub.votes))
        shot(page, "one-click-voted")
        voted = page.locator(".notification-toast", has_text="positive vote").first
        voted.locator(".monaco-button", has_text="Take Vote Back").click()
        check("one click: Take Vote Back sends none", toast("was taken back", 30)
              and fakehub.Hub.votes.get("demo-shard@1.0.0") == "none", (toasts(), fakehub.Hub.votes))
    else:
        print("skip one click votes: this brok does not report installs (brokspace/brok#600)", flush=True)
    clear()
    open_link(query())
    check("one click: the same version again is refused, never replaced", toast("already") and not dialog.count(), toasts())
    clear()
    forget("demo-shard")

    # ------------------------------------------------------------ the command with no link
    editor.command("Brokspace: Install from the Hub")
    asked = page.locator(".quick-input-widget input.input")
    asked.wait_for(state="visible")
    asked.fill("acme/demo-shard@1.0.0")
    page.keyboard.press("Enter")
    body = screen("Install acme/demo-shard 1.0.0")
    check("one click: the command opens the same screen and says it is not pinned", body and "Not pinned" in body, body)
    dialog.locator(".dialog-buttons .monaco-button", has_text="Do Not Install").click()
    time.sleep(1)
    clear()


def main():
    print(f"VS Code {VERSION} ({'Secondary Side Bar' if SECONDARY else 'Activity Bar'})", flush=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = pathlib.Path(tempfile.mkdtemp(prefix="bk-editor-"))
    OUT.mkdir(parents=True, exist_ok=True)
    SHOTS.mkdir(parents=True, exist_ok=True)
    (root / "bin").mkdir()
    shutil.copy(BROK, root / "bin/brok")
    shutil.copy(AGENT, root / "bin/brok-agent")
    for name in ("brok", "brok-agent"):
        (root / "bin" / name).chmod(0o755)
    # Anything that would open a browser does nothing.
    (root / "bin/xdg-open").write_text("#!/bin/sh\n")
    (root / "bin/xdg-open").chmod(0o755)
    # Stand-in agent CLIs. Claude Code answers --version and, like `claude -p`, an answer to the prompt on stdin.
    (root / "bin/claude").write_text(
        '#!/bin/sh\n[ "$1" = --version ] && { echo "9.9.9 (Claude Code)"; exit 0; }\n'
        f'cat > "{root}/claude-asked.txt"\necho "Stand-in Claude says hello."\n')
    (root / "bin/gemini").write_text('#!/bin/sh\n[ "$1" = --version ] && echo "8.8.8 (Gemini CLI)"\nexit 0\n')
    # Codex is installed elsewhere, off the PATH. `codex login status` says it is not logged in, and
    # `codex login` leaves a note of the program and arguments that ran.
    (root / "elsewhere").mkdir()
    (root / "elsewhere/codex").write_text(
        '#!/bin/sh\n[ "$1" = --version ] && { echo "codex-cli 7.7.7"; exit 0; }\n'
        '[ "$1" = login ] && [ "$2" = status ] && exit 1\n'
        f'[ "$1" = login ] && {{ echo "$0 $*" > "{root}/codex-login.txt"; sleep 1; exit 0; }}\nexit 0\n')
    for name in ("claude", "gemini"):
        (root / "bin" / name).chmod(0o755)
    (root / "elsewhere/codex").chmod(0o755)
    env = {key: value for key, value in os.environ.items() if not key.startswith("VSCODE_")}
    # The machine's own agent CLIs are not on the PATH of this run: what is detected must not depend on them.
    clean = [d for d in os.environ["PATH"].split(os.pathsep)
             if not any(os.access(os.path.join(d, n), os.X_OK) for n in ("claude", "codex", "gemini", "qwen"))]
    env.update(HOME=str(root / "home"), BROKSPACE_HOME=str(root / "state"),
               PATH=os.pathsep.join([str(root / "bin"), *clean]))
    (root / "home").mkdir()
    only = [name for name in os.environ.get("BROKSPACE_ONLY", "").split(",") if name]
    hub = None
    if "one_click" in only:
        # brok asks this stand-in for the packages of the links; it is not started for a default run.
        hub, hub_url = fakehub.serve()
        env["BROK_HUB_URL"] = hub_url
        # The voting receipt goes to brok's secret store: the encrypted file, since this run has no keyring.
        env["BROK_SECRET_STORE"] = "file"
    editor_process = None
    ws = None
    try:
        ws = workspace(root, env, server.server_port)
        extensions = f"--extensions-dir={root / 'extensions'}"

        def settings(user):
            (user / "User").mkdir(parents=True, exist_ok=True)
            (user / "User/settings.json").write_text(json.dumps({
                "brokspace.brokPath": str(root / "bin/brok"),
                "brokspace.updates.check": False,
                "brokspace.chat.saveSessions": False,  # History then shows its longest note
                "chat.disableAIFeatures": True,
                "extensions.ignoreRecommendations": True,
                "security.workspace.trust.enabled": False,
                "update.mode": "none",
                "window.dialogStyle": "custom",
                "files.simpleDialog.enable": True,
                "workbench.startupEditor": "none",
            }))

        def install(user, what):
            subprocess.run([str(CODE / "bin/code"), f"--user-data-dir={user}", extensions, "--install-extension", str(what)],
                           env=env, check=True, capture_output=True)

        settings(root / "user-1")
        install(root / "user-1", VSIX)
        if LOCALE and os.environ.get("BROKSPACE_LANGPACK"):
            install(root / "user-1", os.environ["BROKSPACE_LANGPACK"])

        def profile(attempt):
            """A clean user data folder for each start."""
            user = root / f"user-{attempt}"
            settings(user)
            if LOCALE and os.environ.get("BROKSPACE_LANGPACK"):
                # An editor only runs in a language when a pack for it is installed; any pack for the locale will do (the pages are the extension's own).
                pack = next((root / "extensions").glob("*language-pack*"))
                (user / "languagepacks.json").write_text(json.dumps({LOCALE.lower(): {
                    "hash": "0" * 32,
                    "extensions": [{"extensionIdentifier": {"id": pack.name.rsplit("-", 1)[0]}, "version": "1.0.0"}],
                    "translations": {"vscode": str(pack / "translations" / "main.i18n.json")},
                    "label": "Portuguese (Brazil)",
                }}))
            return user

        def command(user, port):
            return [str(CODE / "code"), "--no-sandbox", "--disable-gpu", "--skip-welcome", f"--user-data-dir={user}",
                    extensions, *([f"--locale={LOCALE}"] if LOCALE else []), f"--remote-debugging-port={port}", str(ws)]

        with sync_playwright() as playwright:
            editor_process, _, page, user = start_editor(playwright, command, env, profile)
            page.set_default_timeout(20_000)
            page.set_viewport_size({"width": 1400, "height": 900})
            try:
                # Brokspace is up once its status bar item names the model.
                check("the extension is ready",
                      until(lambda: page.locator(".statusbar", has_text="Brokspace ·").count(), 60))
                phases = {
                    "checks": lambda editor: checks(editor),
                    "pr_review": lambda editor: pr_review(editor, ws, env),
                    "whats_new": whats_new,
                    "brok_yml": lambda editor: brok_yml(editor, ws),
                    "levels": lambda editor: in_real_size(editor, levels, ws, env),
                    "shard_commands": lambda editor: in_real_size(editor, shard_commands, ws, env),
                    "import": lambda editor: import_skill(editor, ws),
                    "link": link_draft,
                    "sidebar": sidebar,
                    "sidebar_looks": lambda editor: sidebar_looks(editor, user),
                    "quick_skills": lambda editor: quick_skills(editor, user),
                    "header_looks": lambda editor: header_looks(editor, user),
                    "code_agents": lambda editor: code_agents(editor, ws, user),
                    "shard_models": lambda editor: shard_models(editor, ws, user, env),
                    "layout": lambda editor: assistant_layout(editor, user),
                    "unified": lambda editor: unified_assistant(editor, ws, user),
                    "search_results": lambda editor: search_results_view(editor, ws, user, env),
                    "ai_models": lambda editor: ai_models(editor, ws, user),
                    "hub": lambda editor: shard_hub(editor, ws, user, env),
                    "hub_looks": lambda editor: hub_looks(editor, ws, env, user),
                    "brok_agents": lambda editor: brok_agents(editor, ws, user, env),
                    "assistant_agents": lambda editor: assistant_agents(editor, ws, user, env),
                    "knowledge": lambda editor: knowledge(editor, ws, user, env),
                    "context_panel": lambda editor: context_panel(editor, ws, user, env),
                    "token_usage": lambda editor: token_usage(editor, ws, user, env),
                    "integrations": lambda editor: in_real_size(editor, integrations, ws, user, env),
                    "search_store": lambda editor: in_real_size(editor, search_store, ws, user, env),
                    "pt_br": lambda editor: pt_br(editor, ws, user),
                    "one_click": lambda editor: one_click(editor, ws, user, env, extensions),
                }
                for name, phase in phases.items():
                    # The Portuguese pass checks the same places by their Portuguese names, and the one-click pass needs a
                    # stand-in Hub and a brok that has `--consent-stdio`: they only run when asked for.
                    if name in only or (not only and name not in ("pt_br", "one_click")):
                        phase(Editor(page))
            except Exception as error:
                check("the run finished", False, error)
            if failures:
                page.screenshot(path=str(OUT / f"{VERSION}-failure.png"))
    finally:
        if editor_process:
            kill_editor(editor_process)
        if ws:
            subprocess.run(["brok", "stop"], cwd=ws, env=env, capture_output=True)
        server.shutdown()
        if hub:
            hub.shutdown()
        shutil.rmtree(root, ignore_errors=True)
    if failures:
        sys.exit(f"{len(failures)} failed: {', '.join(failures)}")


main()
