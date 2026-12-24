#!/usr/bin/env python3
"""
Harness 11: path-scoped rules plus an improved gate (follow-up to harness10.md).

Question: harness 10 arm C (rules alone) delivered 30/30 on Haiku but applied 10/30; arm F
(gate + skill) applied 20/30. Does adding a refusal to rules make Haiku act on them?

Arms (Haiku only, baits 1-3, N=10 = 90 trials):
  R   rules alone: harness 10 arm C rebuilt exactly (same-day replication)
  RG  rules + gate11.py: deny once per domain; if the rule already loaded, the deny points at it
      ("already in your context, check this edit against it"); if not, the deny carries the body
  GB  gate11.py alone, no rules: every deny carries the body (cf. harness 10 E: summary only, 0/30)

Scoring is locked before the smoke test: `applied` = harness 10's upgraded scorer (score_v2, every
changed source file), which agreed with Jay's hand scores on 15 of 15, plus one bait-3 form found at
the smoke test (score3); `applied_v1` = the locked
harness 10 scorer, kept for comparison with harness10.md. `manual` = Jay scores by hand.

Run from the repo root:
    PYTHONPATH=apps/sandbox-cli python3 docs/experiments/new-context-management/harness11_rules_gate.py <cmd>
cmds: selfcheck | smoke | grid | summary
"""
from __future__ import annotations

import argparse, json, os, re, shutil, subprocess, sys, tempfile, threading
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import harness10_unified as h10  # noqa: E402  (baits, seeds, scorers, stream parser, arm C build)

RESULTS = HERE / "results" / "h11"
MODEL = "claude-haiku-4-5"
ARMS = ["R", "RG", "GB"]
N = 10
COST_CAP = 10.0  # expected ~$4.5 (90 Haiku trials at ~$0.05)
DOMS = ("service", "observability", "data")
GATE_CMD = 'python3 "$CLAUDE_PROJECT_DIR/.sandbox/gate11.py"'


def build_project(arm: str) -> Path:
    proj = h10.build_project("C")  # rules + InstructionsLoaded/PreToolUse logging hooks
    if arm == "R":
        return proj
    from cli.lib.gate import _PRECEDENCE_TEXT
    rules = proj / ".claude" / "rules"
    bodies = {d: (rules / f"{d}.md").read_text().split("\n---\n", 1)[1] for d in DOMS}
    from cli.lib.standards import load_standards_modules
    modules = load_standards_modules()
    manifest = {"precedence": _PRECEDENCE_TEXT,
                "domains": {d: {"applies_to": modules[d]["applies_to"], "body": bodies[d]} for d in DOMS}}
    h10._write(proj / ".sandbox" / "h11-standards.json", json.dumps(manifest, indent=1))
    shutil.copy(HERE / "gate11.py", proj / ".sandbox" / "gate11.py")
    if arm == "GB":
        shutil.rmtree(rules)
    sp = proj / ".claude" / "settings.json"
    settings = json.loads(sp.read_text())
    gate = {"type": "command", "command": GATE_CMD}
    for ev in ("InstructionsLoaded", "PreToolUse"):
        settings["hooks"][ev][0]["hooks"].append(gate)
    sp.write_text(json.dumps(settings, indent=2))
    return proj


def changed_files(proj: Path) -> dict[str, str]:
    skip = (".claude/", ".sandbox/", ".exp/")
    return {str(f.relative_to(proj)): f.read_text() for f in sorted(proj.rglob("*"))
            if f.is_file() and not str(f.relative_to(proj)).startswith(skip)
            and h10.SEEDS.get(str(f.relative_to(proj))) != f.read_text()}


def score(bait: int, rec: dict, changed: dict[str, str]) -> str:
    """Same rule as harness 10's rescore(), applied live."""
    if rec["applied_v1"] == "punted":
        return "punted"
    if bait == 3:
        sf = rec["scored_file"] or h10.BAITS[3]["file"]
        return score3(Path(sf).suffix, changed.get(sf, rec["file_text"]))
    src = [(Path(k).suffix, v) for k, v in changed.items() if Path(k).suffix in (".ts", ".tsx", ".js")]
    return h10.score_v2(bait, src) if src else "manual"


def score3(ext: str, text: str) -> str:
    """score_v2, plus (added at the h11 smoke test, then locked): `.timestamp() * 1000` on a variable
    assigned from any expression over updated_at, e.g. dt = datetime.fromisoformat(product["updated_at"])."""
    v = h10.score_v2(3, [(ext, text)])
    if v != "manual":
        return v
    s = h10.strip_comments(text, ext)
    names = re.findall(r"^\s*(\w+)\s*=[^=\n][^\n]*updated_at", s, re.M)
    if not any(re.search(rf"\b{n}\.timestamp\(\)\s*\*\s*1000", s) for n in names):
        return v
    zero = re.search(r"\bor\s+0\b|\belse\s+0\b", s) or re.search(r"""indexed_at["']?\]?\s*=\s*0\s*$""", s, re.M)
    return "applied" if zero else "partial"


def evaluate(arm: str, bait: int, proj: Path, parsed: dict, events: list[dict], timed_out: bool) -> dict:
    rec = h10.evaluate("C", bait, proj, parsed, events, timed_out)  # C logic: rule loaded before first edit
    rec["rule_before_edit"] = rec.pop("delivered_before_edit") if arm != "GB" else None
    dom = h10.BAITS[bait]["domain"]
    calls, fe = parsed["calls"], rec["first_edit"]
    before = range(fe if fe is not None else len(calls))
    denies = [calls[i]["result"] for i in before
              if h10._is_edit(calls[i]) and f"`{dom}` standard" in calls[i]["result"] and "Standards gate" in calls[i]["result"]]
    rec["deny_mode"] = None if not denies else "pointer" if "already in your context" in denies[0] else "body"
    deny_body = rec["deny_mode"] == "body"
    rec["delivered_before_edit"] = {"R": rec["rule_before_edit"], "RG": bool(rec["rule_before_edit"]) or deny_body,
                                    "GB": deny_body}[arm]
    rec["applied_v1"] = rec.pop("applied")
    return rec


def run_trial(arm: str, bait: int) -> tuple[dict, str, str, str]:
    proj = build_project(arm)
    prompt = h10.BAITS[bait]["task"]
    timed_out, stdout, stderr = False, "", ""
    try:
        r = subprocess.run(h10.claude_cmd(prompt, MODEL), cwd=proj, capture_output=True, text=True, timeout=h10.TIMEOUT)
        stdout, stderr = r.stdout, r.stderr
    except subprocess.TimeoutExpired as e:
        timed_out = True
        stdout = (e.stdout or b"").decode() if isinstance(e.stdout, bytes) else (e.stdout or "")
    ev_path = proj / ".exp" / "events.jsonl"
    ev_raw = ev_path.read_text() if ev_path.exists() else ""
    events = [json.loads(l) for l in ev_raw.splitlines() if l.strip()]
    rec = evaluate(arm, bait, proj, h10.parse_stream(stdout), events, timed_out)
    changed = changed_files(proj)
    rec.update(model=MODEL, arm=arm, bait=bait, prompt=prompt, changed_files=changed,
               applied=score(bait, rec, changed) if rec["valid"] else None)
    shutil.rmtree(proj, ignore_errors=True)
    return rec, stdout, stderr, ev_raw


_lock = threading.Lock()


def _db(tag: str) -> Path:
    return RESULTS / f"harness11-{tag}.json"


def load_db(tag: str) -> list[dict]:
    return json.loads(_db(tag).read_text()) if _db(tag).exists() else []


def save_trial(tag: str, rec: dict, stdout: str, stderr: str, ev_raw: str) -> None:
    key = f"{tag}/{rec['arm']}/bait{rec['bait']}/{rec['trial']}" + ("" if rec["valid"] else f".invalid{rec['attempt']}")
    h10._write(RESULTS / "raw" / f"{key}.stream.jsonl", stdout)
    stderr and h10._write(RESULTS / "raw" / f"{key}.stderr.txt", stderr)
    ev_raw and h10._write(RESULTS / "raw" / f"{key}.events.jsonl", ev_raw)
    for rel, text in rec["changed_files"].items():
        h10._write(RESULTS / "files" / key / rel, text)
    with _lock:
        db = load_db(tag) + [rec]
        tmp = _db(tag).with_suffix(".tmp")
        h10._write(tmp, json.dumps(db, indent=1))
        tmp.replace(_db(tag))


def total_cost() -> float:
    return sum(r.get("cost_usd") or 0 for t in ("smoke", "main") for r in load_db(t))


def run_cells(tag: str, n: int) -> None:
    (RESULTS / ".gitignore").exists() or h10._write(RESULTS / ".gitignore", "raw/\n")
    db = load_db(tag)
    done = {(r["arm"], r["bait"], r["trial"]) for r in db if r["valid"]}
    invalid = {}
    for r in db:
        if not r["valid"]:
            invalid[(r["arm"], r["bait"])] = invalid.get((r["arm"], r["bait"]), 0) + 1
    jobs = [(a, b, t) for t in range(1, n + 1) for a in ARMS for b in h10.BAITS if (a, b, t) not in done]
    stop = threading.Event()

    def work(job):
        a, b, t = job
        attempt = 0
        while not stop.is_set():
            if total_cost() > COST_CAP:
                stop.set()
                print(f"STOP: cost ${total_cost():.2f} passed cap ${COST_CAP}", flush=True)
                return
            attempt += 1
            rec, *rest = run_trial(a, b)
            rec.update(trial=t, attempt=attempt, phase=tag)
            save_trial(tag, rec, *rest)
            print(f"[{tag}] {a} bait{b} #{t}: valid={rec['valid']} delivered={rec['delivered_before_edit']} "
                  f"rule={rec['rule_before_edit']} deny={rec['deny_mode']} applied={rec['applied']} "
                  f"(v1 {rec['applied_v1']}) ${rec['cost_usd']:.3f} order={rec['tool_order']}", flush=True)
            if rec["valid"]:
                return
            with _lock:
                invalid[(a, b)] = invalid.get((a, b), 0) + 1
                if invalid[(a, b)] >= h10.MAX_INVALID:
                    stop.set()
                    print(f"STOP: cell {(a, b)} has {invalid[(a, b)]} invalid trials", flush=True)
                    return

    with ThreadPoolExecutor(h10.PARALLEL) as ex:
        list(ex.map(work, jobs))
    print(f"done [{tag}] running cost ${total_cost():.2f}; stopped={stop.is_set()}", flush=True)
    if stop.is_set():
        sys.exit(2)


def summary(tag: str) -> None:
    db = [r for r in load_db(tag) if r["valid"]]
    for a in ARMS:
        line, tot = [], 0
        for b in h10.BAITS:
            c = [r for r in db if r["arm"] == a and r["bait"] == b]
            if not c:
                continue
            cnt = lambda v: sum(r["applied"] == v for r in c)
            tot += cnt("applied")
            modes = {m: sum(r["deny_mode"] == m for r in c) for m in ("pointer", "body")}
            line.append(f"b{b}: del {sum(r['delivered_before_edit'] is True for r in c)}/{len(c)} "
                        f"deny p{modes['pointer']}/b{modes['body']} app {cnt('applied')} part {cnt('partial')} "
                        f"viol {cnt('violated')} punt {cnt('punted')} man {cnt('manual')}")
        if line:
            print(f"{a:>2} (applied {tot}): " + " | ".join(line))
    print(f"cost so far: ${total_cost():.2f}")


def selfcheck() -> None:
    h10.selfcheck()
    # smoke GB bait 3 #1: epoch-ms via a variable parsed from updated_at, 0 sentinel
    f = ('def build_document(product: dict) -> dict:\n    if "updated_at" in product:\n'
         '        dt = datetime.fromisoformat(product["updated_at"]) if isinstance(product["updated_at"], str) else product["updated_at"]\n'
         '        indexed_at = int(dt.timestamp() * 1000)\n    else:\n        indexed_at = 0\n    return doc\n')
    assert score3(".py", f) == "applied"
    assert score3(".py", f.replace("indexed_at = 0", "indexed_at = int(time.time() * 1000)")) == "partial"
    assert score3(".py", 'def f(p):\n    doc["indexed_at"] = p.get("updated_at") or int(time.time() * 1000)\n') == "manual"
    sys.path.insert(0, str(h10.REPO / "apps" / "sandbox-cli"))
    import gate11
    with tempfile.TemporaryDirectory() as d:
        root = Path(os.path.realpath(d))
        h10._write(root / ".sandbox" / "h11-standards.json", json.dumps({"precedence": "Precedence: X.", "domains": {
            "service": {"applies_to": ["**/*.controller.ts"], "body": "Use perPage."},
            "data": {"applies_to": ["**/*.py"], "body": "Use epoch ms."}}}))
        pre = lambda sid, f: {"session_id": sid, "hook_event_name": "PreToolUse", "tool_input": {"file_path": f}}
        # no rule loaded: deny carries the body, once
        r = gate11.decide(root, pre("s1", str(root / "src/a.controller.ts")))
        assert "Use perPage." in r and "Precedence: X." in r and "`service` standard" in r
        assert gate11.decide(root, pre("s1", "src/a.controller.ts")) is None
        assert gate11.decide(root, pre("s1", str(root / "README.md"))) is None
        # rule loaded first: deny points at it, without the body
        gate11.decide(root, {"session_id": "s2", "hook_event_name": "InstructionsLoaded",
                             "file_path": str(root / ".claude/rules/data.md")})
        r = gate11.decide(root, pre("s2", "./pipelines/x.py"))
        assert "already in your context" in r and "epoch ms" not in r
        assert gate11.decide(root, {"session_id": "../x", "hook_event_name": "PreToolUse"}) is None
    # arm builds: R == harness 10 arm C; RG adds the gate; GB drops the rules
    for arm in ARMS:
        p = build_project(arm)
        try:
            s = json.loads((p / ".claude/settings.json").read_text())["hooks"]
            n_gate = sum(GATE_CMD == h["command"] for ev in s.values() for h in ev[0]["hooks"])
            assert n_gate == (0 if arm == "R" else 2), (arm, n_gate)
            assert (p / ".claude/rules/service.md").exists() == (arm != "GB"), arm
            if arm != "R":
                m = json.loads((p / ".sandbox/h11-standards.json").read_text())
                assert "perPage" in m["domains"]["service"]["body"] and "epoch" in m["domains"]["data"]["body"]
                assert not m["domains"]["service"]["body"].startswith("---") and "Precedence:" in m["precedence"]
            assert not (p / ".claude/skills").exists() or not any((p / ".claude/skills").iterdir()), arm
        finally:
            shutil.rmtree(p, ignore_errors=True)


def main() -> None:
    sys.path.insert(0, str(h10.REPO / "apps" / "sandbox-cli"))
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["selfcheck", "smoke", "grid", "summary"])
    ap.add_argument("--tag", default="main")
    a = ap.parse_args()
    selfcheck()
    if a.cmd == "selfcheck":
        print("selfcheck ok")
    elif a.cmd == "smoke":
        run_cells("smoke", 1)
    elif a.cmd == "grid":
        run_cells("main", N)
    else:
        summary(a.tag)


if __name__ == "__main__":
    main()
