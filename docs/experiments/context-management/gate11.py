#!/usr/bin/env python3
"""
Harness 11 gate: the production gate (apps/sandbox-cli/cli/lib/gate.py) changed in two ways.

1. The deny carries the standard's rules, not a one-line summary plus a skill to load.
2. When the domain's `.claude/rules/<domain>.md` has already loaded this session (the
   InstructionsLoaded hook records it here), the deny does not repeat the body. It points
   at the rules already in context and asks for the edit to be checked against them.

Still deny-once per session x domain and fail-open. Hooked on InstructionsLoaded (records
loads) and PreToolUse Edit|Write (decides). Manifest: .sandbox/h11-standards.json =
{"precedence": str, "domains": {dom: {"applies_to": [globs], "body": str}}}.
"""
from __future__ import annotations

import json, os, sys
from fnmatch import fnmatch
from pathlib import Path


def _state(root: Path, sid: str) -> Path:
    return root / ".sandbox" / ".gate" / f"{sid}.json"


def decide(root: Path, event: dict) -> str | None:
    sid = str(event.get("session_id") or "")
    if not sid or "/" in sid or ".." in sid:
        return None
    manifest = json.loads((root / ".sandbox" / "h11-standards.json").read_text())
    sp = _state(root, sid)
    state = json.loads(sp.read_text()) if sp.is_file() else {"loaded": [], "denied": []}
    fp = str(event.get("file_path") or (event.get("tool_input") or {}).get("file_path") or "")
    rel = os.path.relpath(os.path.realpath(os.path.join(root, fp)), root) if fp else ""

    if event.get("hook_event_name") == "InstructionsLoaded":
        for dom in manifest["domains"]:
            if rel == f".claude/rules/{dom}.md" and dom not in state["loaded"]:
                state["loaded"].append(dom)
        reason = None
    else:
        dom = next((d for d, m in sorted(manifest["domains"].items())
                    if d not in state["denied"] and any(fnmatch(rel, g) for g in m["applies_to"])), None)
        if dom is None:
            return None
        state["denied"].append(dom)
        if dom in state["loaded"]:
            reason = (f"Standards gate: this path is governed by the `{dom}` standard, which is already in "
                      f"your context (`.claude/rules/{dom}.md`). Before writing, check this edit against "
                      f"that standard's rules, then retry.")
        else:
            reason = (f"Standards gate: this path is governed by the `{dom}` standard. Its rules:\n\n"
                      f"{manifest['domains'][dom]['body'].strip()}\n\nCheck this edit against these rules, then retry.")
        reason += "\n" + manifest["precedence"]
    sp.parent.mkdir(parents=True, exist_ok=True)
    sp.write_text(json.dumps(state))
    return reason


def main() -> None:
    try:
        event = json.loads(sys.stdin.read() or "{}")
        root = Path(os.environ.get("CLAUDE_PROJECT_DIR") or event.get("cwd") or os.getcwd())
        reason = decide(Path(os.path.realpath(root)), event)
    except Exception:  # fail-open: a broken gate must never block edits
        reason = None
    if reason:
        print(json.dumps({"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny",
                                                 "permissionDecisionReason": reason}}))


if __name__ == "__main__":
    main()
