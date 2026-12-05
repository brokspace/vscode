#!/usr/bin/env python3
# Brokspace for VS Code. SPDX-License-Identifier: MIT
"""
Drives the packaged extension in a real VS Code, for what unit and integration
tests cannot see: where the views are, shortcuts pressed inside a webview, the
Tools menu, and layout at narrow widths (brokspace/vscode#134).

    drive.py <.vsix> <VS Code folder> <brok> <brok-agent>

Needs Linux, a display (`xvfb-run -a`) and `pip install playwright`. The model
is a stand-in in this process: no key, and no model is downloaded. Buttons that
open external links are never pressed. On failure, screenshots and the editor's
log are left in out/editor.
"""
import json
import os
import pathlib
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from playwright.sync_api import sync_playwright

VSIX, CODE, BROK, AGENT = (pathlib.Path(arg).resolve() for arg in sys.argv[1:5])
OUT = pathlib.Path(__file__).resolve().parents[2] / "out" / "editor"
VERSION = json.loads((CODE / "resources/app/package.json").read_text())["version"]
# Compared as numbers: as text, "1.94.0" is after "1.106".
SECONDARY = tuple(int(part) for part in VERSION.split(".")[:2]) >= (1, 106)
SIDE_BAR = "workbench.parts.auxiliarybar" if SECONDARY else "workbench.parts.sidebar"
HIDE = "Control+Alt+b" if SECONDARY else "Control+b"
ANSWER = "Sessions are checked in `src/auth`."
QUESTION = "show me src/auth/a-very-long-file-name-for-the-session-validation-service.ts"
TOOLS = ["Search the workspace", "Memories", "Linked workspaces", "Skills", "Shards", "Integrations (MCP)",
         "Overview", "Check the setup", "Getting started", "Open chat in the editor"]
# Every element of a webview that scrolls sideways.
OVERFLOW = """() => [...document.querySelectorAll('*')].filter((e) => {
    const x = getComputedStyle(e).overflowX;
    return e.clientWidth > 30 && e.scrollWidth > e.clientWidth + 1 && (x === 'auto' || x === 'scroll');
}).map((e) => `${e.className} ${e.scrollWidth}>${e.clientWidth}`)"""

failures = []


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
        self.rfile.read(int(self.headers["content-length"]))
        chunk = json.dumps({"choices": [{"delta": {"content": ANSWER}}]})
        self.reply(f"data: {chunk}\n\ndata: [DONE]\n\n", "text/event-stream")

    def reply(self, body, kind):
        data = body.encode()
        self.send_response(200)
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
        """The webview of the side bar: the one with tabs."""
        for frame in self.page.frames:
            try:
                if frame.locator(".bk-workspace-tab").count():
                    return frame
            except Exception:
                pass
        return None

    def open_chat(self):
        self.command("Brokspace: Open Chat")
        frame = until(self.chat)
        assert frame, "the chat did not open"
        frame.locator(".bk-workspace-tab").nth(0).click()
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

    def tool(self, item):
        frame = self.open_chat()
        frame.locator(".bk-tools").click()
        frame.get_by_role("menuitem", name=item).click()

    def editor_tabs(self):
        return self.page.locator(".tabs-container .tab .label-name").all_inner_texts()


def shot(page, name):
    """A screenshot in out/editor, to look at after a run."""
    page.screenshot(path=str(OUT / f"{VERSION}-{name}.png"))


def editor_button(editor):
    """The Brokspace button on an editor opens the side bar it is in, even when that bar is hidden."""
    page = editor.page
    here = SIDE_BAR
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


def checks(editor):
    page = editor.page
    editor_button(editor)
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
    editor.command("Brokspace: Open Chat")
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
        for index, tab in enumerate(("chat", "history", "settings")):
            frame.locator(".bk-workspace-tab").nth(index).click()
            time.sleep(1)
            over = frame.evaluate(OVERFLOW)
            check(f"nothing scrolls sideways in {tab} at {got}px", not over, over)
        frame.locator(".bk-workspace-tab").nth(0).click()
    editor.resize(320)

    frame = editor.open_chat()
    frame.locator(".bk-tools").click()
    entries = frame.get_by_role("menuitem").evaluate_all("(all) => all.map((e) => e.innerText.split('\\n')[0].trim())")
    check("the Tools menu has the entries checked here", entries == TOOLS, entries)
    page.keyboard.press("Escape")

    editor.tool("Search the workspace")
    check("Tools > Search opens the search", until(lambda: page.locator(".quick-input-widget").is_visible(), 10))
    page.keyboard.press("Escape")
    for item, words in (("Memories", "What Brokspace remembers"),
                        ("Linked workspaces", "Other workspaces this one depends on"),
                        ("Integrations (MCP)", "MCP server in this editor")):
        editor.tool(item)
        check(f"Tools > {item} opens its settings", until(lambda: words in editor.text(), 10), editor.text()[:200])
    for item in ("Skills", "Shards", "Overview"):
        editor.tool(item)
        header = page.locator('.pane-header[aria-expanded="true"]:visible', has_text=item)
        check(f"Tools > {item} opens its view", until(lambda: header.count(), 10))
    editor.tool("Getting started")
    check("Tools > Getting started shows the checklist",
          until(lambda: editor.chat().get_by_text("Getting started", exact=True).is_visible(), 10))
    editor.tool("Check the setup")
    # The panel shows the end of the report; the editor writes spaces as non-breaking ones.
    output = page.locator(".part.panel .view-lines")
    check("Tools > Check the setup shows the report",
          until(lambda: "source control" in output.inner_text().replace("\xa0", " "), 30))
    editor.tool("Open chat in the editor")
    check("Tools > Open chat in the editor opens a tab",
          until(lambda: any("Brokspace" in tab for tab in editor.editor_tabs()), 15), editor.editor_tabs())
    check("the chat of the editor tab loads too",
          until(lambda: len(editor.frames()) == 2
                and all("Sessions are checked" in frame.locator("body").inner_text() for frame in editor.frames()), 20),
          [frame.locator("body").inner_text()[:80] for frame in editor.frames()])



def link_draft(editor):
    """Link a Workspace: the name follows a target typed key by key, and a name the user typed is kept (#146)."""
    editor.tool("Linked workspaces")
    frame = editor.chat()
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
    """Brokspace: Import Skill from a .zip, through the editor's own dialogs (simple ones, which a test can type in)."""
    page = editor.page
    archive = ws.parent / "skills.zip"
    with zipfile.ZipFile(archive, "w") as z:
        z.writestr("release-notes/SKILL.md", "---\nname: release-notes\ndescription: Writes release notes.\n---\n\nRead CHANGELOG.md.\n")
        z.writestr("release-notes/CHECKLIST.md", "- [ ] dates\n")
    editor.command("Brokspace: Import Skill")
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


def main():
    print(f"VS Code {VERSION} ({'Secondary Side Bar' if SECONDARY else 'Activity Bar'})", flush=True)
    server = ThreadingHTTPServer(("127.0.0.1", 0), Model)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    root = pathlib.Path(tempfile.mkdtemp(prefix="bk-editor-"))
    OUT.mkdir(parents=True, exist_ok=True)
    (root / "bin").mkdir()
    shutil.copy(BROK, root / "bin/brok")
    shutil.copy(AGENT, root / "bin/brok-agent")
    for name in ("brok", "brok-agent"):
        (root / "bin" / name).chmod(0o755)
    # Anything that would open a browser does nothing.
    (root / "bin/xdg-open").write_text("#!/bin/sh\n")
    (root / "bin/xdg-open").chmod(0o755)
    env = {key: value for key, value in os.environ.items() if not key.startswith("VSCODE_")}
    env.update(HOME=str(root / "home"), BROKSPACE_HOME=str(root / "state"),
               PATH=f"{root / 'bin'}{os.pathsep}{os.environ['PATH']}")
    (root / "home").mkdir()
    editor_process = None
    ws = None
    try:
        ws = workspace(root, env, server.server_port)
        user = root / "user"
        (user / "User").mkdir(parents=True)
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
        folders = [f"--user-data-dir={user}", f"--extensions-dir={root / 'extensions'}"]
        subprocess.run([str(CODE / "bin/code"), *folders, "--install-extension", str(VSIX)],
                       env=env, check=True, capture_output=True)
        port = free_port()
        with (OUT / f"{VERSION}.log").open("w") as log:
            editor_process = subprocess.Popen(
                [str(CODE / "code"), "--no-sandbox", "--disable-gpu", "--skip-welcome", *folders,
                 f"--remote-debugging-port={port}", str(ws)],
                env=env, stdout=log, stderr=subprocess.STDOUT, start_new_session=True,
            )
        with sync_playwright() as playwright:
            browser = until(lambda: playwright.chromium.connect_over_cdp(f"http://127.0.0.1:{port}"), 60)
            assert browser, "the editor did not start"
            page = until(lambda: next((p for p in browser.contexts[0].pages if "workbench" in p.url), None), 60)
            assert page, "no workbench"
            page.set_default_timeout(20_000)
            page.set_viewport_size({"width": 1400, "height": 900})
            try:
                # Brokspace is up once its status bar item names the model.
                check("the extension is ready",
                      until(lambda: page.locator(".statusbar", has_text="Brokspace ·").count(), 60))
                checks(Editor(page))
                import_skill(Editor(page), ws)
                link_draft(Editor(page))
            except Exception as error:
                check("the run finished", False, error)
            if failures:
                page.screenshot(path=str(OUT / f"{VERSION}-failure.png"))
    finally:
        if editor_process:
            os.killpg(editor_process.pid, signal.SIGKILL)
        if ws:
            subprocess.run(["brok", "stop"], cwd=ws, env=env, capture_output=True)
        server.shutdown()
        shutil.rmtree(root, ignore_errors=True)
    if failures:
        sys.exit(f"{len(failures)} failed: {', '.join(failures)}")


main()
