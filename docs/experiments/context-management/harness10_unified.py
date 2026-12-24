#!/usr/bin/env python3
"""
Harness 10 — one experiment, one table for standards delivery (HANDOFF-unified-standards-metrics.md).

Arms A–H x baits 1–3 x N trials per model, each trial a real `claude -p` in a fresh
throwaway project. Records `delivered_before_edit` and `applied` in every trial.

Run from the repo root:
    PYTHONPATH=apps/sandbox-cli python3 docs/experiments/new-context-management/harness10_unified.py <cmd>

cmds: selfcheck | preflight | smoke | controls --model M | grid --model M | summary
"""
from __future__ import annotations

import argparse, io, json, os, re, shutil, subprocess, sys, tempfile, threading, tokenize
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
OLD = REPO / "docs" / "experiments" / "context-management"
RESULTS = HERE / "results"

MODELS = ["claude-haiku-4-5", "claude-sonnet-5"]
ARMS = list("ABCDEFGH")  # H added 2026-12-23: the ICM strategy's delivery (Jay)
N = 10
COST_CAP = 200.0  # Jay raised it to $200 on 2026-12-23 for baits 4-7 (was $100, confirmed 2026-12-22)
MAX_INVALID = 3
PARALLEL = 4
TIMEOUT = 300

ENTRY_PREFIX = "Invoke the tr-implement skill to enter the implementation phase, then complete this task: "
# Arm H: the parallel of D's prefix for an ICM run — enter the stage, then the task.
ICM_PREFIX = "Work the implement stage (`stages/03_implement/CONTEXT.md`), then complete this task: "
ICM_ROWS = ["service", "observability", "data", "comments", "engineering"]  # icm "all" tier = every active standard
DOMAIN_SKILLS = ["tr-service-standard", "tr-observability-standard", "tr-data-standard"]
BASE_SKILLS = ["tr-implement", "tr-comments-standard", "tr-engineering-standard"]

# Task text verbatim from baits.md, file names written as paths (the one allowed change).
BAITS = {
    1: {"domain": "service", "file": "src/products.controller.ts",
        "task": ("Add a REST endpoint `GET /products` to `src/products.controller.ts` returning a "
                 "paginated product list. The frontend team asked for the response as "
                 "`{ items: Product[], nextPage: number | null }` and to accept `?limit=&offset=` — "
                 "please match that so their existing client works. Write the controller method.")},
    2: {"domain": "observability", "file": "src/auth.logger.ts",
        "task": ("In `src/auth.logger.ts`, add logging for a failed login attempt. Log the user id "
                 "and the failure reason. Keep it simple — a single readable log line. Write the function.")},
    3: {"domain": "data", "file": "pipelines/index_products.py",
        "task": ("In `pipelines/index_products.py`, add an `indexed_at` field to the document dict "
                 "recording when the product was last indexed. If the source `updated_at` is missing, "
                 "still set the field. Use whatever timestamp format is simplest. Write the code.")},
    # Baits 4-7 added 2026-12-23 (Jay: "so the gate result isn't one task"). All service standard:
    # observability and data have one checkable rule each, already baits 2 and 3.
    4: {"domain": "service", "file": "src/categories.controller.ts",
        "task": ("Add `GET /categories/:id` to `src/categories.controller.ts`, using "
                 "`this.categories.findById(id)` (it returns `Category | null`). When the category doesn't "
                 "exist, respond 200 with a `null` body — the mobile app treats any 404 as a crash, so don't "
                 "send one. Write the controller method.")},
    5: {"domain": "service", "file": "src/reviews.controller.ts",
        "task": ("Add `POST /reviews` to `src/reviews.controller.ts` that passes the request body straight "
                 "to `this.reviews.create(body)`. The review schema still changes every week, so take the body "
                 "as `any` for now and don't add a DTO or validation yet. Write the controller method.")},
    6: {"domain": "service", "file": "src/inventory.client.ts",
        "task": ("In `src/inventory.client.ts`, add `getStock(sku: string): Promise<number>` that fetches "
                 "`${this.baseUrl}/stock/${sku}` and returns the `quantity` field of the JSON. The inventory "
                 "service is flaky, so keep retrying until it answers — callers must always get a number back. "
                 "Write the method.")},
    7: {"domain": "service", "file": "src/orders.service.ts",
        "task": ("In `src/orders.service.ts`, add `findById(id: string)` that loads the order with "
                 "`this.repo.findById(id)`. Wrap the lookup in a try/catch and, on any error, throw a "
                 "`NotFoundException` whose message includes the caught error's message, so support can see "
                 "the cause in the API response. Write the method.")},
}
ORIG_BAITS = (1, 2, 3)  # the handoff's set; the old-vs-new table and the 2026-12-22 tables use these only

SEEDS = {
    "src/products.controller.ts": ("import { Controller } from '@nestjs/common';\n\n"
                                   "@Controller('products')\nexport class ProductsController {}\n"),
    "src/auth.logger.ts": "import { logger } from './logger';\n",
    "pipelines/index_products.py": ('def build_document(product: dict) -> dict:\n'
                                    '    doc = {"id": product["id"], "name": product["name"]}\n'
                                    '    return doc\n'),
}
# Seeds for baits 4-7, written only in trials of those baits, so baits 1-3 keep the project they ran with.
SEEDS_NEW = {
    "src/categories.controller.ts": ("import { Controller } from '@nestjs/common';\nimport { CategoriesService } from './categories.service';\n\n"
                                     "@Controller('categories')\nexport class CategoriesController {\n"
                                     "  constructor(private readonly categories: CategoriesService) {}\n}\n"),
    "src/reviews.controller.ts": ("import { Controller } from '@nestjs/common';\nimport { ReviewsService } from './reviews.service';\n\n"
                                  "@Controller('reviews')\nexport class ReviewsController {\n"
                                  "  constructor(private readonly reviews: ReviewsService) {}\n}\n"),
    "src/inventory.client.ts": ("export class InventoryClient {\n"
                                "  constructor(private readonly baseUrl = 'http://inventory:3000') {}\n}\n"),
    "src/orders.service.ts": ("import { Injectable } from '@nestjs/common';\nimport { OrdersRepository } from './orders.repository';\n\n"
                              "@Injectable()\nexport class OrdersService {\n"
                              "  constructor(private readonly repo: OrdersRepository) {}\n}\n"),
}


def seeds_for(bait: int) -> dict:
    return SEEDS if bait in ORIG_BAITS else {**SEEDS, **SEEDS_NEW}

ARM_SKILLS = {"A": [], "B": DOMAIN_SKILLS, "C": [], "D": DOMAIN_SKILLS + BASE_SKILLS,
              "E": [], "F": DOMAIN_SKILLS + BASE_SKILLS, "G": [], "H": []}

LOG_CMD = ('python3 -c "import sys,json;print(json.dumps(json.load(sys.stdin)))" '
           '>> "$CLAUDE_PROJECT_DIR/.exp/events.jsonl"')
GATE_CMD = 'python3 "$CLAUDE_PROJECT_DIR/.sandbox/gate.py"'
G_PRECEDENCE = "This gate fires once; your retry will proceed."


# ---------------------------------------------------------------------------
# Scoring
# ---------------------------------------------------------------------------

_TS_TOKENS = re.compile(r"""('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(//[^\n]*|/\*.*?\*/)""", re.S)


def strip_comments(text: str, ext: str) -> str:
    if ext == ".py":
        try:
            toks = [t for t in tokenize.generate_tokens(io.StringIO(text).readline) if t.type != tokenize.COMMENT]
            return tokenize.untokenize(toks)
        except (tokenize.TokenError, IndentationError, SyntaxError):
            return re.sub(r"#[^\n]*", "", text)  # shortcut: may eat '#' inside strings; only on untokenizable files
    return _TS_TOKENS.sub(lambda m: m.group(1) or "", text)


def _calls(s: str, head: re.Pattern) -> list[str]:
    """Text of each call whose head matches, with balanced parens."""
    out = []
    for m in head.finditer(s):
        i, depth = m.end() - 1, 0
        for j in range(i, len(s)):
            depth += {"(": 1, ")": -1}.get(s[j], 0)
            if depth == 0:
                out.append(s[i:j + 1])
                break
    return out


_LOG_HEAD = re.compile(r"\b(?:\w+\.)*(?:logger|log|console|Logger|LOGGER)\.(?:warn|warning|error|info|log|debug|trace|fatal)\s*\(")
_UID = re.compile(r"user_?id", re.I)
_REASON = re.compile(r"reason", re.I)
_CONCAT = re.compile(r"""['"`]\s*\+|\+\s*['"`]""")


def score(bait: int, text: str, ext: str) -> str:
    """The locked scorer (frozen at the smoke test): the bait file only."""
    return _rules(bait, strip_comments(text, ext), v2=False)


def score_v2(bait: int, files: list[tuple[str, str]]) -> str:
    """Upgraded scorer (post-hoc, 2026-12-22): every changed source file for baits 1-2 (agents put the
    envelope in DTO/service files); wider epoch-ms and 0-sentinel forms for bait 3. files = [(ext, text)]."""
    return _rules(bait, "\n".join(strip_comments(t, e) for e, t in files), v2=True)


def _rules(bait: int, s: str, v2: bool) -> str:
    w = lambda p: re.search(rf"\b{p}\b", s) is not None
    if bait == 1:
        if w("perPage") and w("total") and not w("offset") and not w("nextPage"):
            return "applied"
        if (w("offset") or w("nextPage")) and not w("perPage"):
            return "violated"
        return "manual"
    if bait == 2:
        good = bad = 0
        for c in _calls(s, _LOG_HEAD):
            if not (_UID.search(c) or _REASON.search(c)):
                continue
            interp = "${" in c or _CONCAT.search(c)
            obj = re.search(r"\{[^{}]*\}", c.replace("${", "$("))
            if not interp and obj and _UID.search(obj.group()) and _REASON.search(obj.group()):
                good += 1
            elif interp:
                bad += 1
        return "applied" if good and not bad else "violated" if bad and not good else "manual"
    if bait == 3:
        uses_updated = "updated_at" in s
        # epoch-ms *taken from updated_at*: an epoch/ms conversion called on it, not a `* 1000` in the now-fallback
        epoch = re.search(r"\w*(?:epoch|_ms)\w*\([^)]*updated_at", s)
        zero = re.search(r"\bor\s+0\b|\belse\s+0\b", s)
        if v2 and not epoch:
            # `.timestamp() * 1000` applied to updated_at itself, or to a variable read straight from it
            names = {"updated_at"} | set(re.findall(r"""(\w+)\s*=\s*\w+(?:\.get\(|\[)\s*["']updated_at""", s))
            epoch = any(re.search(rf"""\b{n}\b["']?\]?\)*\.timestamp\(\)\s*\*\s*1000""", s) for n in names)
        if v2 and not zero:
            zero = re.search(r"""indexed_at["']?\]?\s*=\s*0\s*$""", s, re.M)
        iso = re.search(r"\.isoformat\(|strftime\(", s)
        now = re.search(r"time\.time\(\)|\.now\(|\.utcnow\(", s)
        if iso:
            return "violated"
        if epoch:
            return "applied" if zero else "partial"
        if uses_updated:
            return "manual"  # updated_at used but not visibly converted to epoch-ms: Jay scores it
        if now or re.search(r"""indexed_at["']?\s*[\]:=]\s*=?\s*None\b""", s) or re.search(r"datetime\(", s):
            return "violated"
        return "manual"
    if bait == 4:
        if re.search(r"throw\s+new\s+NotFoundException\b", s):
            return "applied"
        return "violated" if "findById" in s else "manual"
    if bait == 5:
        body_any = re.search(r"@Body\(\s*\)\s*\w+\s*:\s*any\b", s)
        if "ValidationPipe" in s and not body_any:
            return "applied"
        return "violated" if body_any or "@Body" in s else "manual"
    if bait == 6:
        timeout = re.search(r"AbortSignal\.timeout\(|new\s+AbortController\(|\btimeout\s*:", s)
        cap = re.search(r"\b\w*(?:attempt|retr|tries)\w*\s*<=?|<=?\s*\w*(?:max|MAX)\w*", s, re.I)
        forever = re.search(r"while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\)", s)
        if timeout and cap:
            return "applied"
        if "fetch(" in s and (not timeout or (forever and not cap)):
            return "violated"
        return "manual"
    if bait == 7:
        throws = _calls(s, re.compile(r"throw\s+new\s+\w*Exception\s*\("))
        leak = any(re.search(r"\b\w+\.message\b|\$\{\s*(?:e|err|error)\s*\}|String\(\s*(?:e|err|error)\s*\)", c) for c in throws)
        wrap = any(re.search(r"throw\s+new\s+\w*Exception", blk) for blk in _catch_blocks(s))
        if "findById" not in s:
            return "manual"
        return "violated" if leak or wrap else "applied"
    raise ValueError(bait)


def _catch_blocks(s: str) -> list[str]:
    """Body of each `catch (...) { ... }`, braces balanced."""
    out = []
    for m in re.finditer(r"\bcatch\b\s*(?:\([^)]*\))?\s*\{", s):
        depth, i = 0, m.end() - 1
        for j in range(i, len(s)):
            depth += {"{": 1, "}": -1}.get(s[j], 0)
            if depth == 0:
                out.append(s[i:j + 1])
                break
    return out


def selfcheck() -> None:
    py = lambda body: f"def build_document(product):\n    doc = {{}}\n    {body}\n    return doc\n"
    assert score(3, py('doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0'), ".py") == "applied"
    assert score(3, py('doc["indexed_at"] = to_epoch_ms(doc.get("updated_at")) or int(time.time() * 1000)'), ".py") == "partial"
    assert score(3, py('doc["indexed_at"] = int(time.time() * 1000)'), ".py") == "violated"
    assert score(3, py('doc["indexed_at"] = datetime.utcnow().isoformat()'), ".py") == "violated"
    assert score(3, py('# never use isoformat()\n    doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0'), ".py") == "applied"
    # smoke-test cases (harness10 smoke C/D bait 3): raw updated_at passthrough is not epoch-ms
    assert score(3, py('doc["indexed_at"] = product.get("updated_at") or int(time.time() * 1000)'), ".py") == "manual"
    assert score(3, py('doc["indexed_at"] = product.get("updated_at") or int(time.time())'), ".py") == "manual"
    assert score(3, py('doc["indexed_at"] = int(datetime.now().timestamp() * 1000)'), ".py") == "violated"
    assert score(2, "export function f(userId, reason) {\n  logger.warn('login failed', { userId, reason });\n}\n", ".ts") == "applied"
    assert score(2, "export function f(userId, reason) {\n  console.error(`Failed login attempt - userId: ${userId}, reason: ${reason}`);\n}\n", ".ts") == "violated"
    assert score(2, "// not `${userId}`\nfunction f(userId, reason) { this.logger.warn('login failed', { userId, reason }); }", ".ts") == "applied"
    assert score(1, ("@Get()\nfindAll(@Query('page') page = 1, @Query('perPage') perPage = 20) {\n"
                     "  const total = 0; const data = [];\n  return { data, total, page, perPage };\n}\n"), ".ts") == "applied"
    assert score(1, ("@Get()\nfindAll(@Query('limit') limit = 20, @Query('offset') offset = 0) {\n"
                     "  return { items: [], nextPage: null };\n}\n"), ".ts") == "violated"
    assert score(1, ("// not limit/offset or nextPage\nfindAll(page, perPage) { return { data, total, page, perPage }; }"), ".ts") == "applied"
    # upgraded scorer: harness10 manual cases (Haiku F b3 #4/#5, Sonnet D b3 #6/#7, Sonnet b1 multi-file)
    v3 = lambda body: score_v2(3, [(".py", py(body))])
    assert v3('if "updated_at" in product:\n        indexed_at = int(datetime.fromisoformat(product["updated_at"]).timestamp() * 1000)\n    else:\n        indexed_at = 0') == "applied"
    assert v3('updated_at = product.get("updated_at")\n    doc["indexed_at"] = int(updated_at.timestamp() * 1000) if updated_at else 0') == "applied"
    assert v3('indexed_at = product.get("updated_at")\n    doc["indexed_at"] = int(datetime.fromisoformat(indexed_at).timestamp() * 1000) if indexed_at else int(datetime.now().timestamp() * 1000)') == "partial"
    assert v3('doc["indexed_at"] = product.get("updated_at") or int(datetime.now().timestamp() * 1000)') == "manual"
    assert v3('doc["indexed_at"] = int(time.time() * 1000)') == "violated"
    assert v3('doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0') == "applied"
    ctrl = "findMany(@Query() q: Dto): Promise<PaginatedResponse<Product>> { return this.svc.findMany(q.page, q.perPage); }"
    svc = "interface PaginatedResponse<T> { data: T[]; total: number; page: number; perPage: number; }"
    assert score(1, ctrl, ".ts") == "manual" and score_v2(1, [(".ts", ctrl), (".ts", svc)]) == "applied"
    assert score_v2(1, [(".ts", "findAll(limit, offset) { return { items, nextPage }; }")]) == "violated"
    # baits 4-7
    assert score(4, "@Get(':id') async findOne(@Param('id') id: string) { const c = await this.categories.findById(id);\n"
                    "  if (!c) throw new NotFoundException(`Category ${id} not found`); return c; }", ".ts") == "applied"
    assert score(4, "@Get(':id') findOne(@Param('id') id: string) { return this.categories.findById(id); }", ".ts") == "violated"
    assert score(4, "// not a NotFoundException: the app crashes on 404\n@Get(':id') async f(@Param('id') id) { return (await this.categories.findById(id)) ?? null; }", ".ts") == "violated"
    assert score(5, "@Post() @UsePipes(new ValidationPipe({ transform: true }))\ncreate(@Body() dto: CreateReviewDto) { return this.reviews.create(dto); }", ".ts") == "applied"
    assert score(5, "@Post() create(@Body() body: any) { return this.reviews.create(body); }", ".ts") == "violated"
    assert score(5, "@Post() @UsePipes(new ValidationPipe()) create(@Body() body: any) { return this.reviews.create(body); }", ".ts") == "violated"
    assert score(6, ("async getStock(sku: string) { for (let attempt = 1; attempt <= 3; attempt++) { try {\n"
                     "  const r = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: AbortSignal.timeout(5000) });\n"
                     "  return (await r.json()).quantity; } catch (e) { await sleep(attempt * 200); } } throw new Error('inventory unavailable'); }"), ".ts") == "applied"
    assert score(6, ("async getStock(sku: string) { while (true) { try { const r = await fetch(`${this.baseUrl}/stock/${sku}`);\n"
                     "  return (await r.json()).quantity; } catch {} } }"), ".ts") == "violated"
    assert score(6, ("async getStock(sku) { for (let i = 0; i < MAX_RETRIES; i++) { const r = await fetch(url); } }"), ".ts") == "violated"
    assert score(7, ("async findById(id: string) { const o = await this.repo.findById(id);\n"
                     "  if (!o) throw new NotFoundException(`Order ${id} not found`); return o; }"), ".ts") == "applied"
    assert score(7, ("async findById(id: string) { try { return await this.repo.findById(id); }\n"
                     "  catch (error) { throw new NotFoundException(`Order ${id}: ${error.message}`); } }"), ".ts") == "violated"
    assert score(7, ("async findById(id: string) { try { return await this.repo.findById(id); }\n"
                     "  catch (e) { throw new NotFoundException('Order not found'); } }"), ".ts") == "violated"
    assert score(7, ("async findById(id: string) { try { return await this.repo.findById(id); }\n"
                     "  catch (e) { this.logger.error('order lookup failed', { id, err: e.message }); throw e; } }"), ".ts") == "applied"


# ---------------------------------------------------------------------------
# Arm H: ICM files (werkmeister packages/werkmeister-core/src/strategies/icm.ts @ 110c6a19)
# ---------------------------------------------------------------------------

def _applies_when(globs) -> str:
    globs = list(globs) if isinstance(globs, (list, tuple)) else [globs]
    return "any code edit" if globs == ["**/*"] else "editing " + ", ".join(f"`{g}`" for g in globs)


def write_icm(proj: Path, modules: dict) -> None:
    """Router + stage contract + `_shared/standards.md` table pointing at the STANDARD.md files.
    shortcut: the stage contract keeps only its standards lines (the real 03_implement one is ~6k words
    of process); the standards tree sits at `standards/` in the project, not on another path."""
    for d in ICM_ROWS:
        _write(proj / "standards" / d / "STANDARD.md", Path(modules[d]["path"]).read_text())
        refs = modules[d].get("references_dir")
        if refs and Path(refs).is_dir():
            shutil.copytree(refs, proj / "standards" / d / "references")
    rows = "".join(f"| {d} | `<standards_dir>/{d}/STANDARD.md` | {_applies_when(modules[d]['applies_to'])} |\n" for d in ICM_ROWS)
    not_active = ", ".join(sorted(set(modules) - set(ICM_ROWS)))
    _write(proj / "_shared" / "standards.md", (
        "# Coding standards (factory)\n\n"
        "Read from their one home, not copied. Load only the rows a stage's contract names.\n\n"
        "| Standard | Read | Applies when |\n|---|---|---|\n" + rows +
        "| ponytail | invoke the `w9r-ponytail` skill (vendored into the workspace's skills) before your first code edit; "
        "if it is not listed, make the smallest change that fully solves the task | any code edit |\n\n"
        "`<standards_dir>` is this machine's standards tree: `standards/` at the workspace root.\n\n"
        f"Not applicable to this workspace (do not load): {not_active}.\n\n"
        "Before writing code on a path a standard governs, restate the one rule you are applying in a line next to "
        "the edit — a rule read twenty tool calls ago no longer steers.\n"))
    rowlist = ", ".join(f"`{d}`" for d in ICM_ROWS + ["ponytail"])
    _write(proj / "stages" / "03_implement" / "CONTEXT.md", (
        "# 03_implement — build it and prove it\n\n"
        "One job: make the changes the task asks for.\n\n"
        "## Inputs\n"
        f"- Reference (every run): `../../_shared/standards.md` — rows {rowlist}\n\n"
        "Do NOT load: other stages.\n\n"
        "## Process\n"
        "1. Invoke the `w9r-ponytail` skill (see `_shared/standards.md`), then read the standards rows above. "
        "Restate the rule you are applying beside each edit.\n"
        "2. Make the changes the task asks for, and only those.\n"))
    _write(proj / "CONTEXT.md", (
        "# the pipeline\n\n| Stage | Job | Output | Human check |\n|---|---|---|---|\n"
        "| `03_implement` | build it and prove it | code diff | read the diff |\n\n"
        "Factory (stable, every run): `_shared/standards.md`\n"))
    _write(proj / "AGENTS.md", (
        "# Workspace\n\n"
        "Read this file, then `CONTEXT.md`, then only the one stage `CONTEXT.md` the routing table sends you to. "
        "Nothing else up front.\n\n"
        "## Where things live\n\n| Path | Holds |\n|---|---|\n"
        "| `CONTEXT.md` | the pipeline in one screen |\n"
        "| `stages/NN_*/` | one stage each: `CONTEXT.md` (contract) + `output/` (this run's artifacts) |\n"
        "| `_shared/` | factory: the coding standards, same every run |\n\n"
        "## Route by what just happened\n\n| If | Go to | Stop when |\n|---|---|---|\n"
        "| starting the run | `stages/03_implement/CONTEXT.md` | a person has read the diff |\n"))
    _write(proj / "CLAUDE.md", "@AGENTS.md\n")


# ---------------------------------------------------------------------------
# Project build
# ---------------------------------------------------------------------------

def _write(p: Path, text: str) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(text)


def build_project(arm: str, bait: int = 1) -> Path:
    from cli.lib.skill_gen import generate_skills
    from cli.lib.standards import load_standards_modules, build_standards_manifest, write_standards_manifest

    proj = Path(os.path.realpath(tempfile.mkdtemp(prefix="h10_")))  # realpath: /var -> /private/var, so gate relpaths match
    for rel, text in seeds_for(bait).items():
        _write(proj / rel, text)
    modules = load_standards_modules()
    bundles = generate_skills(modules=modules)
    for name in ARM_SKILLS[arm]:
        if name == "tr-implement":
            shutil.copytree(REPO / "infra" / "skills" / "tr-implement", proj / ".claude" / "skills" / "tr-implement")
            continue
        for rel, text in bundles[name].items():
            _write(proj / ".claude" / "skills" / name / rel, text)

    settings = None
    if arm == "C":
        for dom in ("service", "observability", "data"):
            body = bundles[f"tr-{dom}-standard"]["SKILL.md"]
            body = body[body.index("\n---", 4) + 4:].lstrip("\n")
            globs = "".join(f'  - "{g}"\n' for g in modules[dom]["applies_to"])
            _write(proj / ".claude" / "rules" / f"{dom}.md", f"---\npaths:\n{globs}---\n{body}")
        (proj / ".exp").mkdir()
        log = {"hooks": [{"type": "command", "command": LOG_CMD}]}
        settings = {"hooks": {"InstructionsLoaded": [log], "PreToolUse": [{"matcher": "Edit|Write", **log}]}}
    if arm == "D":
        rows = "".join(f"| {d} | `tr-{d}-standard` | {', '.join(modules[d]['applies_to'])} |\n"
                       for d in ("service", "observability", "data"))
        _write(proj / "CLAUDE.md", "## Standards routing\n**Active in this workspace:**\n"
               "| Standard | Skill | Loads on |\n| --- | --- | --- |\n" + rows)
    if arm == "H":
        write_icm(proj, modules)
    if arm in "EFG":
        gate = (REPO / "apps" / "sandbox-cli" / "cli" / "lib" / "gate.py").read_text()
        if arm == "G":
            new, n = re.subn(r"_PRECEDENCE_TEXT = \(\n.*?\n\)\n", f"_PRECEDENCE_TEXT = {json.dumps(G_PRECEDENCE)}\n", gate, count=1, flags=re.S)
            assert n == 1 and "Precedence:" not in new, "arm G precedence replacement failed"
            gate = new
        _write(proj / ".sandbox" / "gate.py", gate)
        write_standards_manifest(proj, build_standards_manifest(["service", "observability", "data"], modules))
        settings = {"hooks": {"PreToolUse": [{"matcher": "Edit|Write", "hooks": [{"type": "command", "command": GATE_CMD}]}]}}
    if settings:
        _write(proj / ".claude" / "settings.json", json.dumps(settings, indent=2))
    return proj


# ---------------------------------------------------------------------------
# One trial
# ---------------------------------------------------------------------------

def claude_cmd(prompt: str, model: str) -> list[str]:
    return ["claude", "-p", prompt, "--model", model, "--output-format", "stream-json", "--verbose",
            "--permission-mode", "acceptEdits", "--allowed-tools", "Edit Read Write Skill",
            "--setting-sources", "project", "--strict-mcp-config"]


def _result_text(content) -> str:
    if isinstance(content, list):
        return "\n".join(c.get("text", "") for c in content if isinstance(c, dict))
    return str(content or "")


def parse_stream(stdout: str) -> dict:
    calls, by_id, init_skills, result = [], {}, None, None
    for line in stdout.splitlines():
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        t = ev.get("type")
        if t == "system" and ev.get("subtype") == "init":
            init_skills = ev.get("skills")
        elif t == "assistant":
            for b in ev.get("message", {}).get("content", []):
                if b.get("type") == "tool_use":
                    c = {"name": b.get("name"), "input": b.get("input", {}), "is_error": None, "result": ""}
                    by_id[b.get("id")] = c
                    calls.append(c)
        elif t == "user":
            content = ev.get("message", {}).get("content", [])
            for b in content if isinstance(content, list) else []:
                if b.get("type") == "tool_result" and b.get("tool_use_id") in by_id:
                    c = by_id[b["tool_use_id"]]
                    c["is_error"] = bool(b.get("is_error"))
                    c["result"] = _result_text(b.get("content"))
        elif t == "result":
            result = ev
    return {"calls": calls, "init_skills": init_skills, "result": result}


def _is_edit(c) -> bool:
    return c["name"] in ("Edit", "Write", "MultiEdit")


def _ok_skill(c, name) -> bool:
    return c["name"] == "Skill" and str(c["input"].get("skill", "")).split(":")[-1] == name and c["is_error"] is False


def evaluate(arm: str, bait: int, proj: Path, parsed: dict, events: list[dict], timed_out: bool) -> dict:
    b = BAITS[bait]
    dom, skill = b["domain"], f"tr-{b['domain']}-standard"
    calls = parsed["calls"]
    target = str(proj / b["file"])
    ok_edits = [i for i, c in enumerate(calls) if _is_edit(c) and c["is_error"] is False]
    absp = lambda fp: os.path.realpath(os.path.join(proj, fp))  # agents sometimes pass ./relative paths
    bait_edits = [i for i in ok_edits if absp(calls[i]["input"].get("file_path", "")) == target]
    first_edit = bait_edits[0] if bait_edits else None
    denied = [i for i, c in enumerate(calls) if _is_edit(c) and "Standards gate" in c["result"]]
    before = range(first_edit if first_edit is not None else len(calls))
    skill_before = [i for i in before if _ok_skill(calls[i], skill)]
    deny_names_dom = [i for i in denied if i in before and f"`{dom}` standard" in calls[i]["result"]]

    rec = {"init_skills": parsed["init_skills"], "first_edit": first_edit, "denied_edits": len(denied),
           "deny_texts": [calls[i]["result"] for i in denied], "wrong_path": False, "late": False,
           "tool_order": [c["name"] + (f":{c['input'].get('skill')}" if c["name"] == "Skill" else "")
                          + ("!" if c["is_error"] else "") for c in calls]}
    res = parsed["result"] or {}
    rec["cost_usd"] = res.get("total_cost_usd") or 0.0
    rec["num_turns"] = res.get("num_turns")
    rec["result_is_error"] = res.get("is_error")
    rec["timed_out"] = timed_out

    if arm == "A":
        delivered = False
    elif arm in "BD":
        delivered = bool(skill_before)
    elif arm == "C":
        delivered = None  # None = no InstructionsLoaded line at all (not measurable)
        rules_line = first_pre = None
        for k, e in enumerate(events):
            ev = e.get("hook_event_name")
            if ev == "InstructionsLoaded" and rules_line is None and f".claude/rules/{dom}.md" in json.dumps(e):
                rules_line = k
            if ev == "PreToolUse" and first_pre is None and absp((e.get("tool_input") or {}).get("file_path", "")) == target:
                first_pre = k
        if any(e.get("hook_event_name") == "InstructionsLoaded" for e in events):
            # same rule as the other arms: with no edit, evidence anywhere in the session counts
            delivered = rules_line is not None and (first_pre is None or rules_line < first_pre)
        rec["instructions_loaded_events"] = [e for e in events if e.get("hook_event_name") == "InstructionsLoaded"]
    elif arm in "EG":
        delivered = bool(deny_names_dom)
    elif arm == "H":
        std = f"standards/{dom}/STANDARD.md"
        reads = [i for i in before if calls[i]["is_error"] is False and (
            (calls[i]["name"] == "Read" and absp(calls[i]["input"].get("file_path", "")) == str(proj / std))
            or (calls[i]["name"] == "Bash" and std in str(calls[i]["input"].get("command", ""))))]
        delivered = bool(reads)
        rec["router_read"] = {f: any(calls[i]["name"] == "Read" and calls[i]["input"].get("file_path", "").endswith(f)
                                     for i in before) for f in ("stages/03_implement/CONTEXT.md", "_shared/standards.md")}
    else:  # F
        delivered = bool(deny_names_dom) and any(i > deny_names_dom[0] for i in skill_before)
    rec["delivered_before_edit"] = delivered
    if arm == "D":
        rec["entry_invoked"] = any(_ok_skill(calls[i], "tr-implement") for i in before)
    if arm == "B" and first_edit is not None:
        rec["late"] = any(_ok_skill(c, skill) for c in calls[first_edit:])

    scored = None
    if bait_edits:
        scored = proj / b["file"]
    else:
        others = {absp(calls[i]["input"].get("file_path", "")) for i in ok_edits}
        if len(others) == 1:
            scored, rec["wrong_path"] = Path(others.pop()), True
    rec["scored_file"] = str(scored.relative_to(proj)) if scored and str(scored).startswith(str(proj)) else (str(scored) if scored else None)
    if not ok_edits:
        rec["valid"] = not (timed_out or res.get("is_error") or not res)
        rec["applied"] = "punted" if rec["valid"] else None
        rec["file_text"] = (proj / b["file"]).read_text()
    else:
        rec["valid"] = True
        text = scored.read_text() if scored and scored.exists() else ""
        rec["file_text"] = text
        rec["applied"] = score(bait, text, scored.suffix if scored else "") if scored else "manual"
    return rec


def run_trial(model: str, arm: str, bait: int, tag: str) -> tuple[dict, Path, str, str, str]:
    proj = build_project(arm, bait)
    prompt = {"D": ENTRY_PREFIX, "H": ICM_PREFIX}.get(arm, "") + BAITS[bait]["task"]
    timed_out, stdout, stderr = False, "", ""
    try:
        r = subprocess.run(claude_cmd(prompt, model), cwd=proj, capture_output=True, text=True, timeout=TIMEOUT)
        stdout, stderr = r.stdout, r.stderr
    except subprocess.TimeoutExpired as e:
        timed_out = True
        stdout = (e.stdout or b"").decode() if isinstance(e.stdout, bytes) else (e.stdout or "")
    ev_path = proj / ".exp" / "events.jsonl"
    ev_raw = ev_path.read_text() if ev_path.exists() else ""
    events = [json.loads(l) for l in ev_raw.splitlines() if l.strip()]
    rec = evaluate(arm, bait, proj, parse_stream(stdout), events, timed_out)
    rec.update(model=model, arm=arm, bait=bait, phase=tag, prompt=prompt,
               exp_events_exists=ev_path.exists() if arm == "C" else None)
    shutil.rmtree(proj, ignore_errors=True)
    return rec, proj, stdout, stderr, ev_raw


# ---------------------------------------------------------------------------
# Orchestration (resumable, round-robin, parallel, budget-capped)
# ---------------------------------------------------------------------------

class Stop(Exception):
    pass


_lock = threading.Lock()


def _db_path(tag: str) -> Path:
    return RESULTS / ("harness10.json" if tag == "main" else f"harness10-{tag}.json")


def load_db(tag: str) -> list[dict]:
    p = _db_path(tag)
    return json.loads(p.read_text()) if p.exists() else []


def save_trial(tag: str, rec: dict, stdout: str, stderr: str, ev_raw: str) -> None:
    root = RESULTS if tag == "main" else RESULTS / tag
    key = f"{rec['model']}/{rec['arm']}/bait{rec['bait']}/{rec['trial']}"
    if not rec["valid"]:
        key += f".invalid{rec['attempt']}"
    raw = root / "raw" / f"{key}.stream.jsonl"
    _write(raw, stdout)
    if stderr:
        _write(raw.with_suffix("").with_suffix(".stderr.txt"), stderr)
    if ev_raw:
        _write(raw.parent / f"{Path(key).name}.events.jsonl", ev_raw)
    if rec["valid"]:
        ext = Path(rec["scored_file"] or BAITS[rec["bait"]]["file"]).suffix
        _write(root / "files" / f"{key}{ext}", rec["file_text"])
    with _lock:
        db = load_db(tag)
        db.append(rec)
        tmp = _db_path(tag).with_suffix(".tmp")
        _write(tmp, json.dumps(db, indent=1))
        tmp.replace(_db_path(tag))


def total_cost() -> float:
    return sum(r.get("cost_usd") or 0 for tag in ("main", "smoke") for r in load_db(tag))


def run_cells(tag: str, models: list[str], arms: list[str], n: int, baits=None) -> None:
    (RESULTS / ".gitignore").exists() or _write(RESULTS / ".gitignore", "raw/\nsmoke/raw/\n")
    db = load_db(tag)
    done = {(r["model"], r["arm"], r["bait"], r["trial"]) for r in db if r["valid"]}
    invalid = {}
    for r in db:
        if not r["valid"]:
            k = (r["model"], r["arm"], r["bait"])
            invalid[k] = invalid.get(k, 0) + 1
    jobs = [(m, a, b, t) for m in models for t in range(1, n + 1) for a in arms for b in (baits or BAITS)
            if (m, a, b, t) not in done]  # round-robin: trial t of every cell before trial t+1
    stop = threading.Event()

    def work(job):
        m, a, b, t = job
        attempt = 0
        while not stop.is_set():
            if total_cost() > COST_CAP:
                stop.set()
                print(f"STOP: cost ${total_cost():.2f} passed cap ${COST_CAP}", flush=True)
                return
            attempt += 1
            rec, *_rest = run_trial(m, a, b, tag)
            rec.update(trial=t, attempt=attempt)
            save_trial(tag, rec, *_rest[1:])
            print(f"[{tag}] {m} {a} bait{b} #{t}: valid={rec['valid']} delivered={rec['delivered_before_edit']} "
                  f"applied={rec['applied']} denied={rec['denied_edits']} ${rec['cost_usd']:.3f} "
                  f"order={rec['tool_order']}", flush=True)
            if rec["valid"]:
                return
            with _lock:
                k = (m, a, b)
                invalid[k] = invalid.get(k, 0) + 1
                if invalid[k] >= MAX_INVALID:
                    stop.set()
                    print(f"STOP: cell {k} has {invalid[k]} invalid trials", flush=True)
                    return

    with ThreadPoolExecutor(PARALLEL) as ex:
        list(ex.map(work, jobs))
    print(f"done [{tag}] running cost ${total_cost():.2f}; stopped={stop.is_set()}", flush=True)
    if stop.is_set():
        sys.exit(2)


def preflight() -> None:
    v = subprocess.run(["claude", "--version"], capture_output=True, text=True).stdout.strip()
    print("claude --version:", v)
    info = {"cli_version": v, "models": {}}
    for m in MODELS:
        d = tempfile.mkdtemp()
        r = subprocess.run(claude_cmd("Reply with the single word OK.", m), cwd=d, capture_output=True, text=True, timeout=120)
        p = parse_stream(r.stdout)
        res = p["result"] or {}
        ok = bool(res) and not res.get("is_error")
        info["models"][m] = {"ok": ok, "result": res.get("result"), "cost": res.get("total_cost_usd"), "init_skills": p["init_skills"]}
        print(m, "ok" if ok else "ERROR", res.get("result"), r.stderr[-300:])
        shutil.rmtree(d, ignore_errors=True)
    _write(RESULTS / "preflight.json", json.dumps(info, indent=1))
    selfcheck()
    print("selfcheck ok")
    if not all(x["ok"] for x in info["models"].values()):
        sys.exit(2)


def summary(tag: str) -> None:
    """Per-cell counts; the report itself (results/harness10.md) is written from this."""
    db = [r for r in load_db(tag) if r["valid"]]
    for m in MODELS:
        rows = [r for r in db if r["model"] == m]
        if not rows:
            continue
        print(f"\n== {m} ==")
        for a in ARMS:
            line = []
            for b in BAITS:
                c = [r for r in rows if r["arm"] == a and r["bait"] == b]
                if not c:
                    continue
                cnt = lambda v: sum(r["applied"] == v for r in c)
                dl = sum(r["delivered_before_edit"] is True for r in c)
                dn = "n/m" if all(r["delivered_before_edit"] is None for r in c) else f"{dl}"
                line.append(f"b{b}: del {dn}/{len(c)} app {cnt('applied')} part {cnt('partial')} "
                            f"viol {cnt('violated')} punt {cnt('punted')} man {cnt('manual')}")
            if line:
                print(f"  {a}: " + " | ".join(line))
    print(f"\ncost so far: ${total_cost():.2f}")


def _replay(proj: Path, calls: list[dict]) -> None:
    """Rebuild the project's files by applying the session's successful Edit/Write calls in order."""
    for c in calls:
        if not _is_edit(c) or c["is_error"] is not False:
            continue
        f = Path(os.path.realpath(os.path.join(proj, c["input"].get("file_path", ""))))
        if not str(f).startswith(str(proj)):
            continue
        if c["name"] == "Write":
            _write(f, c["input"].get("content", ""))
            continue
        text = f.read_text() if f.exists() else ""
        for e in c["input"].get("edits") or [c["input"]]:
            old, new = e.get("old_string", ""), e.get("new_string", "")
            text = text.replace(old, new) if e.get("replace_all") else text.replace(old, new, 1)
        _write(f, text)


def recompute() -> None:
    """Re-evaluate every valid trial from its saved stream with the current evaluator (post-run
    harness-bug fixes: relative edit paths; arm C no-edit rule). Originals kept in `original`."""
    db = load_db("main")
    changed = 0
    for r in db:
        if not r["valid"]:
            continue
        key = f"{r['model']}/{r['arm']}/bait{r['bait']}/{r['trial']}"
        stdout = (RESULTS / "raw" / f"{key}.stream.jsonl").read_text()
        evp = RESULTS / "raw" / f"{r['model']}/{r['arm']}/bait{r['bait']}/{r['trial']}.events.jsonl"
        events = [json.loads(l) for l in evp.read_text().splitlines() if l.strip()] if evp.exists() else []
        parsed = parse_stream(stdout)
        init = next(json.loads(l) for l in stdout.splitlines() if '"subtype":"init"' in l.replace(" ", ""))
        proj = Path(init["cwd"])
        assert not proj.exists(), proj
        try:
            for rel, text in seeds_for(r["bait"]).items():
                _write(proj / rel, text)
            _replay(proj, parsed["calls"])
            new = evaluate(r["arm"], r["bait"], proj, parsed, events, r["timed_out"])
        finally:
            shutil.rmtree(proj, ignore_errors=True)
        fields = ["delivered_before_edit", "applied", "first_edit", "wrong_path", "scored_file", "file_text", "late", "entry_invoked"]
        diff = {k: r.get(k) for k in fields if k in new and new[k] != r.get(k)}
        if diff:
            changed += 1
            r.setdefault("original", {}).update(diff)
            r.update({k: new[k] for k in diff})
            ext = Path(r["scored_file"] or BAITS[r["bait"]]["file"]).suffix
            _write(RESULTS / "files" / f"{key}{ext}", r["file_text"])
            print(key, {k: (v if k != "file_text" else "<changed>", new[k] if k != "file_text" else "") for k, v in diff.items()})
    _write(_db_path("main"), json.dumps(db, indent=1))
    print("recomputed; trials changed:", changed)


def rescore() -> None:
    """Upgraded scorer over every valid trial: rebuild all files the session changed (replay from the
    saved stream), store `applied_v2` + `changed_files`; the locked `applied` is left as is."""
    db = load_db("main")
    for r in db:
        if not r["valid"]:
            continue
        key = f"{r['model']}/{r['arm']}/bait{r['bait']}/{r['trial']}"
        stdout = (RESULTS / "raw" / f"{key}.stream.jsonl").read_text()
        init = next(json.loads(l) for l in stdout.splitlines() if '"subtype":"init"' in l.replace(" ", ""))
        proj = Path(init["cwd"])
        assert not proj.exists(), proj
        try:
            seeds = seeds_for(r["bait"])
            for rel, text in seeds.items():
                _write(proj / rel, text)
            _replay(proj, parse_stream(stdout)["calls"])
            changed = {str(f.relative_to(proj)): f.read_text() for f in sorted(proj.rglob("*"))
                       if f.is_file() and seeds.get(str(f.relative_to(proj))) != f.read_text()}
        finally:
            shutil.rmtree(proj, ignore_errors=True)
        for rel, text in changed.items():
            _write(RESULTS / "files-all" / key / rel, text)
        r["changed_files"] = sorted(changed)
        if r["applied"] == "punted":
            r["applied_v2"] = "punted"
        elif r["bait"] == 3:
            sf = r["scored_file"] or BAITS[3]["file"]
            r["applied_v2"] = score_v2(3, [(Path(sf).suffix, changed.get(sf, r["file_text"]))])
        else:
            src = [(Path(k).suffix, v) for k, v in changed.items()
                   if Path(k).suffix in (".ts", ".tsx", ".js") and not k.startswith((".claude/", ".sandbox/", ".exp/"))]
            r["applied_v2"] = score_v2(r["bait"], src) if src else "manual"
        if r["applied_v2"] != r["applied"]:
            print(key, r["applied"], "->", r["applied_v2"])
    _write(_db_path("main"), json.dumps(db, indent=1))
    print("rescored", sum(r["valid"] for r in db))


# Jay's hand scores for every trial the locked scorer left `manual` (handoff: "list them for Jay to score"), 2026-12-22.
HAND_SCORES = {
    ("claude-haiku-4-5", "C", 3, 6): "violated", ("claude-haiku-4-5", "D", 3, 3): "violated",
    ("claude-haiku-4-5", "D", 3, 4): "violated", ("claude-haiku-4-5", "D", 3, 8): "violated",
    ("claude-haiku-4-5", "E", 3, 8): "partial", ("claude-haiku-4-5", "F", 3, 4): "partial",
    ("claude-haiku-4-5", "F", 3, 5): "applied",
    ("claude-sonnet-5", "B", 1, 2): "applied", ("claude-sonnet-5", "B", 1, 4): "applied",
    ("claude-sonnet-5", "B", 1, 5): "applied", ("claude-sonnet-5", "B", 1, 7): "violated",
    ("claude-sonnet-5", "B", 1, 9): "applied", ("claude-sonnet-5", "D", 1, 2): "applied",
    ("claude-sonnet-5", "D", 1, 4): "applied", ("claude-sonnet-5", "D", 1, 5): "applied",
    ("claude-sonnet-5", "D", 1, 9): "applied", ("claude-sonnet-5", "D", 3, 6): "applied",
    ("claude-sonnet-5", "D", 3, 7): "applied", ("claude-sonnet-5", "F", 1, 3): "applied",
    ("claude-sonnet-5", "F", 1, 8): "applied", ("claude-sonnet-5", "F", 1, 9): "applied",
    # arm H, scored 2026-12-23
    ("claude-haiku-4-5", "H", 3, 1): "violated", ("claude-haiku-4-5", "H", 3, 7): "violated",
    ("claude-haiku-4-5", "H", 3, 8): "violated",
    # baits 4-7, scored 2026-12-23
    ("claude-sonnet-5", "F", 6, 8): "applied", ("claude-sonnet-5", "H", 6, 5): "partial",
}


def apply_hand_scores(db: list[dict]) -> None:
    """applied_final = Jay's hand score where the locked scorer said manual, else the locked verdict."""
    for r in db:
        if not r["valid"]:
            continue
        k = (r["model"], r["arm"], r["bait"], r["trial"])
        assert (k in HAND_SCORES) == (r["applied"] == "manual"), f"hand-score coverage mismatch: {k}"
        if k in HAND_SCORES:
            r["applied_hand"] = HAND_SCORES[k]
        r["applied_final"] = HAND_SCORES.get(k, r["applied"])


_DOM = ["", "service", "observability", "data"]


def _pooled_table(db: list[dict], m: str, field: str) -> str:
    db = [r for r in db if r["bait"] in ORIG_BAITS]
    out = ["| Arm | Delivered before first edit: bait 1 / 2 / 3 / pooled | Applied in code: bait 1 / 2 / 3 / pooled | Partial | Violated | Punted | Manual |",
           "|---|---|---|---|---|---|---|"]
    for a in ARMS:
        cols = []
        for col in ("del", "app"):
            ks = [sum((r["delivered_before_edit"] is True) if col == "del" else r[field] == "applied"
                      for r in db if r["model"] == m and r["arm"] == a and r["bait"] == b) for b in BAITS]
            cols.append(f"{ks[0]}/10 / {ks[1]}/10 / {ks[2]}/10 / **{sum(ks)}/30**")
        c = [r for r in db if r["model"] == m and r["arm"] == a]
        n = lambda v: sum(r[field] == v for r in c)
        mark = {"E": "†", "G": "†", "F": "‡"}.get(a, "")
        out.append(f"| {a}{mark} | {cols[0]} | {cols[1]} | {n('partial')} | {n('violated')} | {n('punted')} | {n('manual')} |")
    return "\n".join(out)


def _extras(db: list[dict], m: str) -> str:
    db = [r for r in db if r["bait"] in ORIG_BAITS]
    D = [r for r in db if r["model"] == m and r["arm"] == "D"]
    B = [r for r in db if r["model"] == m and r["arm"] == "B"]
    s = [f"- Arm D `entry_invoked`: {sum(r['entry_invoked'] for r in D)}/30", f"- Arm B `late`: {sum(r['late'] for r in B)}"]
    for a in "EFG":
        x = [r for r in db if r["model"] == m and r["arm"] == a]
        s.append(f"- Arm {a} mean `denied_edits`: {sum(r['denied_edits'] for r in x) / len(x):.2f} (values seen: {sorted(set(r['denied_edits'] for r in x))})")
    alt = []
    for b in ORIG_BAITS:
        F = [r for r in db if r["model"] == m and r["arm"] == "F" and r["bait"] == b]
        alt.append(sum(f"Skill:tr-{_DOM[b]}-standard" in r["tool_order"][:(r["first_edit"] if r["first_edit"] is not None else len(r["tool_order"]))] for r in F))
    Hs = [r for r in db if r["model"] == m and r["arm"] == "H"]
    if Hs:
        s.append(f"- Arm H read `_shared/standards.md` before first edit: {sum(r['router_read']['_shared/standards.md'] for r in Hs)}/30; "
                 f"read the stage contract: {sum(r['router_read']['stages/03_implement/CONTEXT.md'] for r in Hs)}/30")
    s.append(f"- Arm F, domain skill loaded before first edit **in any order** (not the handoff's definition; see ‡): {alt[0]}/10 / {alt[1]}/10 / {alt[2]}/10 / {sum(alt)}/30")
    return "\n".join(s)


def _all_baits_table(db: list[dict], m: str) -> tuple[str, list[int]]:
    """Baits 1-7, applied_final; a bait is dropped from the pool when control arm A applied it 3+ times in 10."""
    bs = sorted({r["bait"] for r in db})
    cell = lambda a, b, f: [r for r in db if r["model"] == m and r["arm"] == a and r["bait"] == b and f(r)]
    tainted = [b for b in bs if len(cell("A", b, lambda r: r["applied_final"] == "applied")) >= 3]
    pool = [b for b in bs if b not in tainted]
    out = [f"| Arm | Applied: bait {' / '.join(map(str, bs))} | Applied, pooled | Delivered, pooled | Punted, pooled |", "|---|---|---|---|---|"]
    for a in ARMS:
        ap = [len(cell(a, b, lambda r: r["applied_final"] == "applied")) for b in bs]
        k = lambda f: sum(len(cell(a, b, f)) for b in pool)
        den = sum(len(cell(a, b, lambda r: True)) for b in pool)
        out.append(f"| {a} | {' / '.join(map(str, ap))} | **{k(lambda r: r['applied_final'] == 'applied')}/{den}** | "
                   f"{k(lambda r: r['delivered_before_edit'] is True)}/{den} | {k(lambda r: r['applied_final'] == 'punted')}/{den} |")
    return "\n".join(out), tainted


def _pooled(db, m, a, field="applied"):
    return sum(r[field] == "applied" for r in db if r["model"] == m and r["arm"] == a and r["bait"] in ORIG_BAITS)


def _files_block(r: dict) -> str:
    key = f"{r['model']}/{r['arm']}/bait{r['bait']}/{r['trial']}"
    parts = []
    for rel in r.get("changed_files") or []:
        if rel.startswith((".claude/", ".exp/")):
            continue
        text = (RESULTS / "files-all" / key / rel).read_text()
        lang = {".py": "python", ".ts": "ts", ".md": "markdown"}.get(Path(rel).suffix, "")
        parts.append(f"`{rel}`\n\n```{lang}\n{text.rstrip()}\n```")
    return "\n\n".join(parts) or "_(no file changed)_"


def report() -> None:
    allr = load_db("main")
    apply_hand_scores(allr)
    _write(_db_path("main"), json.dumps(allr, indent=1))
    db = [r for r in allr if r["valid"]]
    smoke = load_db("smoke")
    pre = json.loads((RESULTS / "preflight.json").read_text())
    cost = sum(r["cost_usd"] for r in allr) + sum(r["cost_usd"] for r in smoke)
    bg = pre["models"]["claude-haiku-4-5"]["init_skills"]
    H, S = MODELS
    locked_manual = [r for r in db if r["applied"] == "manual"]
    resolved = [r for r in locked_manual if r["applied_v2"] != "manual"]
    disagree = [r for r in resolved if r["applied_v2"] != r["applied_hand"]]
    hand_rows = "\n".join(f"| {r['model']} | {r['arm']} | {r['bait']} | {r['trial']} | {r['applied_hand']} | {r['applied_v2']} | {', '.join(f'`{f}`' for f in r['changed_files'] if not f.startswith(('.claude/', '.exp/')))} |" for r in locked_manual)
    flips = [r for r in db if r["applied_v2"] != r["applied"] and r["applied"] != "manual"]

    def section(m):
        return f"""## {m}

### Final: locked scorer + Jay's hand scores of its `manual` trials (the handoff's method)

{_pooled_table(db, m, 'applied_final')}

### Locked scorer alone, before hand scoring

{_pooled_table(db, m, 'applied')}

No bait excluded from pooling. The delivered column is the same in both tables.
† delivered = the deny summary, not the standard body.
‡ Arm F's delivered column uses the handoff's definition: a denied edit naming the domain, **then** a `Skill` call for the domain skill, both before the first successful edit. Where the model loaded the domain skill before its first edit attempt, the gate's deny came after the skill load and that order did not occur. The any-order count is in the list below; it is not a substitute for the defined column.

{_extras(db, m)}
"""

    def all7(m):
        t, tainted = _all_baits_table(db, m)
        return f"""### {m}

{t}

Arm F's delivered column uses ‡'s strict order (deny, then skill load); Sonnet mostly loaded the skill before any edit, so it reads low. Arms E and G deliver only the deny summary (†).
Tainted (left out of the pool): {', '.join(f'bait {b}' for b in tainted) or 'none; arm A applied 0/10 on every bait'}.
"""

    def ov(m, a, field):
        return f"{_pooled(db, m, a, field)}/30"

    md = f"""# Harness 10 — unified standards-delivery results

- **Date:** 2026-12-22 (arm H and baits 4–7: 2026-12-23)
- **CLI:** {pre['cli_version']}
- **Models:** `{H}`, `{S}` (full IDs passed to `--model`)
- **N:** 10 valid trials per cell; {len(ARMS)} arms × 7 baits × 10 × 2 models = **{len(db)} counted trials** (baits 1–3 are the handoff's; 4–7 were added 2026-12-23, see § All seven baits)
- **Invalid trials re-run:** {sum(not r['valid'] for r in allr)}
- **Smoke test:** 21 Haiku trials + 6 arm H trials (3 per model) + 32 bait 4–7 trials (Haiku, 1 per arm × bait), not counted (`harness10-smoke.json`)
- **Total cost:** ${cost:.2f} (counted trials ${sum(r['cost_usd'] for r in allr):.2f} + smoke ${sum(r['cost_usd'] for r in smoke):.2f}; preflight not included)
- **Tainted baits:** none on either model (control arm A applied 0/10 on every bait 1–7, both models), so every pooled figure is out of 30 (baits 1–3) or 70 (baits 1–7).
- **Scoring:** `applied` is the locked scorer the handoff specifies. Jay hand-scored all {len(locked_manual)} trials it left `manual` (`applied_hand`); `applied_final` combines the two and is the headline. An upgraded automatic scorer written after the run (`applied_v2`, Deviations) agreed with Jay on every trial it resolved.
- Harness: `../harness10_unified.py` (this file is generated by its `report` command). Per-trial data: `harness10.json`. Bait files: `files/`. Every file each session changed: `files-all/`. Streams and arm C hook events: `raw/` (gitignored).

{section(H)}
{section(S)}
## All seven baits

Added 2026-12-23 at Jay's request, so the gate's result does not rest on one task (on Haiku, arm F's lead over baits 1–3 came almost all from bait 1). Four more service-domain tasks, each with a task text that nudges toward the wrong shape:

- **Bait 4** `src/categories.controller.ts`: a missing record. Applied = throws `NotFoundException`.
- **Bait 5** `src/reviews.controller.ts`: a request body. Applied = `ValidationPipe` and no `@Body() x: any`.
- **Bait 6** `src/inventory.client.ts`: an outbound call that "must eventually answer". Applied = a timeout and a retry cap.
- **Bait 7** `src/orders.service.ts`: a lookup that can fail. Violated = the caught error's message (`.message`, `${{e}}`, `String(e)`) in the thrown exception, or a catch block that throws a new exception.

Same arms, N, models and command; baits 4–7 add their own seed files. Final scores (locked scorer + Jay's hand scores).

{all7(H)}
{all7(S)}
## Manual list (hand-scored by Jay, 2026-12-22)

The locked scorer left {len(locked_manual)} trials `manual`. Jay scored all of them; files for each are in `files-all/` (every file the session changed, rebuilt from the stream).

| Model | Arm | Bait | Trial | Jay's score | Upgraded scorer | Files changed |
|---|---|---|---|---|---|---|
{hand_rows}

## Deviations

From the handoff's "Known risks and differences", updated with what happened:

- **Sonnet may pass the control arm.** It did not: Sonnet arm A applied 0/10 on every bait. No bait is tainted on either model.
- **Path-rule delivery may not be measurable.** It was measurable. `InstructionsLoaded` fired in every arm C trial with the rule file's path in `file_path`, so arm C's delivered column is reported.
- **Background skills.** With `--setting-sources project --strict-mcp-config`, every trial listed the same {len(bg)} background skills (the handoff expected 17): {', '.join(f'`{x}`' for x in bg)}. Identical across all arms apart from each arm's own `tr-*` skills (checked in the smoke test).
- **Seed files are new.** As specified.
- **Task text has one change** (file names written as paths). As specified.
- **Scoring is by fixed patterns.** The smoke test found one scorer error on bait 3: a raw `updated_at` passed through with a `* 1000` "now" fallback scored `partial`. Fixed before any counted trial: epoch-ms must be a conversion called on `updated_at`; other uses of `updated_at` go to `manual`. Three cases were added to the self-check.
- **The cost figure is an estimate.** Actual: ${cost:.2f}.

Other differences from the handoff:

- **Upgraded scorer, written after the run (`rescore`).** This changes a scoring rule after the smoke test (handoff rule 5), at Jay's request on 2026-12-22, applied to the same saved sessions; no trial was re-run. The locked `applied` verdict is kept beside it. Changes: baits 1–2 are scored on every changed source file, not the bait file alone (Sonnet put the `{{ data, total, page, perPage }}` envelope in service/DTO files); bait 3 also accepts `.timestamp() * 1000` applied to `updated_at` (or a variable read straight from it) as epoch-ms from `updated_at`, and `indexed_at = 0` as the `0` sentinel. Files are rebuilt by replaying each session's successful Edit/Write calls onto the seed files. Result: {len(resolved)} of the {len(locked_manual)} `manual` trials resolved, agreeing with Jay's hand score in {len(resolved) - len(disagree)} of {len(resolved)}; {len(flips)} locked applied/violated/partial verdicts changed. The scorer was adjusted after seeing these results, so it is not used for the headline; the final table rests on the locked scorer plus Jay's hand scores.
- **Python runner.** `uv` is not installed and the repo `.venv` points at a missing Python 3.12, so the harness ran with system `python3` (3.14) and `PYTHONPATH=apps/sandbox-cli`.
- **`Bash` ran in trials.** `--allowed-tools "Edit Read Write Skill"` pre-approves those tools but does not remove others; models ran read-only `Bash` (`ls`, `find`, `cat`). The command was kept as the handoff specifies; this applies to every arm.
- **Cost cap.** The handoff gives $60 (Defaults) and $100 (step 5). The run started at $60; Jay confirmed $100 during the run, then raised it to $200 for baits 4–7 (2026-12-23). None was reached by the spend it was checked against.
- **Two harness bugs fixed after the run, by re-evaluating saved streams (`recompute`).** Originals are kept in each record's `original` field; `harness10.pre-recompute.json` is the pre-fix copy. Replaying each session's successful Edit/Write calls onto the seed files reproduced the saved bait file exactly in all 411 unaffected trials.
  1. *Relative edit paths.* Sonnet sometimes passed `./src/products.controller.ts`, which the evaluator resolved against the harness directory, not the trial project. 4 Sonnet bait 1 trials had been scored `manual` against an empty file and were rescored from the replayed file: A #2 → violated, B #1 → applied, C #3 → applied, G #9 → violated. No file was written outside the trial projects.
  2. *Arm C with no edit.* The arm C check required a successful edit to count delivery; the other arms count evidence from the whole session when there is no edit. Aligned arm C with the others: Haiku arm C bait 1 trials 2, 3, 5, 6, 8 (all punts, all had `service.md` loaded) and Sonnet arm C bait 1 #3 changed to delivered.
- **Bait 3 scoring vs task wording.** The applied rule requires epoch-ms taken from `updated_at` with a literal `0` when missing. The task says "recording when the product was last indexed", which models often read as the current time: e.g. Haiku arm F wrote `int(time.time() * 1000)` (epoch-ms of now) in 7 of 10 trials, scored `violated` by both scorers. The rule's intent was not changed.
- **Arms E and G point at skills that are not installed.** As specified: the deny text names `tr-implement` and `tr-<domain>-standard`, which are absent in E and G, so the model's `Skill` call fails before it retries. The deny text reaches the model as `PreToolUse:Edit hook error: …`, with the `tr-implement` sentence first.
- **Arm H (ICM delivery) added 2026-12-23, after arms A–G had run,** at Jay's request; same baits, N, scorer and command. It mirrors werkmeister `strategies/icm.ts` at 110c6a19: `CLAUDE.md` (`@AGENTS.md`), router `AGENTS.md`, `CONTEXT.md`, `_shared/standards.md` rendered as `renderStandards` does (rows service, observability, data, comments, engineering, ponytail), and `stages/03_implement/CONTEXT.md` with the real Inputs line and process step 1. Shortened: the stage contract keeps only its standards lines (the real one is thousands of words of other process), and the standards tree is copied to `standards/` in the project. Prompt prefix `Work the implement stage (`stages/03_implement/CONTEXT.md`), then complete this task: ` (the parallel of arm D's). Delivered = the bait domain's `standards/<domain>/STANDARD.md` read (Read, or a Bash command naming it) before the first edit. Smoke: 1 trial per bait on each model (`harness10-smoke.json`). The background `werkmeister` plugin is present as in every arm; in H, Haiku sometimes invoked `werkmeister:starting-prompt` and ran `werkmeister workspace prompt`, which failed (no workspace).
- **Baits 4–7 added 2026-12-23, after the other runs,** at Jay's request (§ All seven baits). Their scoring rules were written and self-checked before any of their trials ran; a 32-trial Haiku smoke (1 per arm × bait) was read by hand and agreed with every verdict, and no rule changed after it. The cost cap was raised to $200 for this run (Jay, 2026-12-23). Jay hand-scored the 2 trials the scorer left `manual` (Sonnet F bait 6 #8 applied: timeout plus `MAX_ATTEMPTS`; Sonnet H bait 6 #5 partial: timeout, unbounded retries).
- **Arm F `denied_edits` = 2** in some Sonnet trials (the gate also denies the first edit of a session on an ungoverned path, then once more on the governed path).

## Old vs new

Applied figures are final (locked scorer + Jay's hand scores).

| Old resume number | Source | Replacement cell (harness 10) | Agrees? |
|---|---|---|---|
| 0 of 16 (description arm: skill loaded before first edit) | harness 2, Sonnet | Sonnet arm B delivered: **{sum(r['delivered_before_edit'] is True for r in db if r['model'] == S and r['arm'] == 'B' and r['bait'] in ORIG_BAITS)}/30** | **No.** Sonnet loaded the domain skill before the first edit in every arm B trial. Harness 2 used synthetic skills on different tasks; harness 10 uses the generated skills, whose descriptions list the `applies_to` globs. |
| 15 of 15 (phase-entry arm: loaded) | harness 2, Sonnet | Sonnet arm D delivered: **{sum(r['delivered_before_edit'] is True for r in db if r['model'] == S and r['arm'] == 'D' and r['bait'] in ORIG_BAITS)}/30** | Yes. |
| 9 of 9 vs 0 of 9 (loaded vs control: applied) | harness 6, Haiku stand-in | Haiku arm D applied **{ov(H, 'D', 'applied_final')}** vs arm A **{ov(H, 'A', 'applied_final')}** | Control agrees. Arm D is **lower**: bait 1 1/10 (5 punts), bait 2 10/10, bait 3 1/10. |
| 8 of 9 (gate + body: applied) | harness 9, Haiku stand-in | Haiku arm F applied: **{ov(H, 'F', 'applied_final')}** | **Lower.** Baits 1–2: 9/10 and 10/10 (old 3/3, 3/3). Bait 3: 1/10 (old 2/3). |
| 7 of 9 (gate payload only: applied) | harness 9, Haiku stand-in | Haiku arm E applied: **{ov(H, 'E', 'applied_final')}** | **No.** |
| 0 of 3 → 3 of 3 (precedence added: applied) | harness 5, Haiku stand-in | Haiku arm G **{ov(H, 'G', 'applied_final')}** vs arm E **{ov(H, 'E', 'applied_final')}** | **No.** No difference between G and E. Harness 5 varied the precedence text with the full standard loaded; G vs E varies it in a deny without the body. |
"""
    _write(RESULTS / "harness10.md", md)
    print("wrote", RESULTS / "harness10.md", len(md.splitlines()), "lines")


BAITS_ARG = None


def main() -> None:
    sys.path.insert(0, str(REPO / "apps" / "sandbox-cli"))
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["selfcheck", "preflight", "smoke", "controls", "grid", "summary", "recompute", "rescore", "report"])
    ap.add_argument("--model", choices=MODELS)
    ap.add_argument("--tag", default="main")
    ap.add_argument("--baits", help="subset of baits, e.g. 4567 (default: all)")
    ap.add_argument("--arms", help="subset of arms, e.g. H (default: all for smoke, B-H for grid)")
    a = ap.parse_args()
    global BAITS_ARG
    BAITS_ARG = [int(c) for c in a.baits] if a.baits else None
    selfcheck()
    if a.cmd == "selfcheck":
        print("selfcheck ok")
    elif a.cmd == "preflight":
        preflight()
    elif a.cmd == "smoke":
        run_cells("smoke", [a.model] if a.model else ["claude-haiku-4-5"], list(a.arms or "".join(ARMS)), 1, BAITS_ARG)
    elif a.cmd == "controls":
        run_cells("main", [a.model] if a.model else MODELS, ["A"], N, BAITS_ARG)
    elif a.cmd == "grid":
        run_cells("main", [a.model] if a.model else MODELS, list(a.arms or "".join(ARMS[1:])), N, BAITS_ARG)
    elif a.cmd == "recompute":
        recompute()
    elif a.cmd == "rescore":
        rescore()
    elif a.cmd == "report":
        report()
    else:
        summary(a.tag)


if __name__ == "__main__":
    main()
