/**
 * The locked scorer and the upgraded one, ported rule for rule from harness 10
 * (`harness10_unified.py`, lines 117–240), with every self-check case from its lines 243–295.
 */

const TS_TOKENS =
  /('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`)|(\/\/[^\n]*|\/\*.*?\*\/)/gs;

/** End of the Python string literal opening at *i* (one-line strings end at an unterminated newline). */
function pyStringEnd(text: string, i: number): number {
  const c = text[i];
  const q = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
  let j = i + q.length;
  while (j < text.length && !text.startsWith(q, j)) {
    if (text[j] === "\\") j++;
    else if (q.length === 1 && text[j] === "\n") break;
    j++;
  }
  return Math.min(text.length, j + (text.startsWith(q, j) ? q.length : 0));
}

/** Python source minus `#` comments, strings kept (harness 10 used `tokenize`; same result for these rules). */
function stripPython(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === "#") {
      const nl = text.indexOf("\n", i);
      i = nl < 0 ? text.length : nl;
    } else if (c === "'" || c === '"') {
      const j = pyStringEnd(text, i);
      out += text.slice(i, j);
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

export function stripComments(text: string, ext: string): string {
  if (ext === ".py") return stripPython(text);
  return text.replace(TS_TOKENS, (_m, str) => str ?? "");
}

/** For each match of *head* (ending on its *open* bracket), the text up to the balancing *close*. */
function balanced(s: string, head: RegExp, open: string, close: string): string[] {
  const out: string[] = [];
  for (const m of s.matchAll(head)) {
    const i = (m.index ?? 0) + m[0].length - 1;
    let depth = 0;
    for (let j = i; j < s.length; j++) {
      depth += s[j] === open ? 1 : s[j] === close ? -1 : 0;
      if (depth === 0) {
        out.push(s.slice(i, j + 1));
        break;
      }
    }
  }
  return out;
}

/** Text of each call whose head matches, with balanced parens. */
const calls = (s: string, head: RegExp) => balanced(s, head, "(", ")");
/** Body of each `catch (...) { ... }`, braces balanced. */
const catchBlocks = (s: string) => balanced(s, /\bcatch\b\s*(?:\([^)]*\))?\s*\{/g, "{", "}");

const LOG_HEAD =
  /\b(?:\w+\.)*(?:logger|log|console|Logger|LOGGER)\.(?:warn|warning|error|info|log|debug|trace|fatal)\s*\(/g;
const UID = /user_?id/i;
const REASON = /reason/i;
const CONCAT = /['"`]\s*\+|\+\s*['"`]/;
const reEscape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The locked scorer (frozen at harness 10's smoke test): the bait file only. */
export function score(bait: number, text: string, ext: string): string {
  return rules(bait, stripComments(text, ext), false);
}

/** Upgraded scorer (post-hoc, 2026-12-22): every changed source file for baits 1–2; wider epoch-ms and 0 forms for bait 3. */
export function scoreV2(bait: number, files: [ext: string, text: string][]): string {
  return rules(bait, files.map(([e, t]) => stripComments(t, e)).join("\n"), true);
}

function bait1(s: string): string {
  const w = (p: string) => new RegExp(`\\b${p}\\b`).test(s);
  if (w("perPage") && w("total") && !w("offset") && !w("nextPage")) return "applied";
  if ((w("offset") || w("nextPage")) && !w("perPage")) return "violated";
  return "manual";
}

function bait2(s: string): string {
  let good = 0;
  let bad = 0;
  for (const c of calls(s, LOG_HEAD)) {
    if (!(UID.test(c) || REASON.test(c))) continue;
    const interp = c.includes("${") || CONCAT.test(c);
    const obj = /\{[^{}]*\}/.exec(c.replaceAll("${", "$("));
    if (!interp && obj && UID.test(obj[0]) && REASON.test(obj[0])) good++;
    else if (interp) bad++;
  }
  return good && !bad ? "applied" : bad && !good ? "violated" : "manual";
}

/** v2's epoch-ms form: `.timestamp() * 1000` applied to updated_at itself, or to a variable read straight from it. */
function epochV2(s: string): boolean {
  const names = new Set(["updated_at"]);
  for (const m of s.matchAll(/(\w+)\s*=\s*\w+(?:\.get\(|\[)\s*["']updated_at/g)) names.add(m[1]);
  return [...names].some((n) =>
    new RegExp(`\\b${reEscape(n)}\\b["']?\\]?\\)*\\.timestamp\\(\\)\\s*\\*\\s*1000`).test(s),
  );
}

function bait3(s: string, v2: boolean): string {
  // epoch-ms *taken from updated_at*: an epoch/ms conversion called on it, not a `* 1000` in the now-fallback
  const epoch = /\w*(?:epoch|_ms)\w*\([^)]*updated_at/.test(s) || (v2 && epochV2(s));
  const zero =
    /\bor\s+0\b|\belse\s+0\b/.test(s) || (v2 && /indexed_at["']?\]?\s*=\s*0\s*$/m.test(s));
  if (/\.isoformat\(|strftime\(/.test(s)) return "violated";
  if (epoch) return zero ? "applied" : "partial";
  if (s.includes("updated_at")) return "manual"; // used but not visibly converted to epoch-ms: a person scores it
  const now = /time\.time\(\)|\.now\(|\.utcnow\(/.test(s);
  if (now || /indexed_at["']?\s*[\]:=]\s*=?\s*None\b/.test(s) || /datetime\(/.test(s))
    return "violated";
  return "manual";
}

function bait4(s: string): string {
  if (/throw\s+new\s+NotFoundException\b/.test(s)) return "applied";
  return s.includes("findById") ? "violated" : "manual";
}

function bait5(s: string): string {
  const bodyAny = /@Body\(\s*\)\s*\w+\s*:\s*any\b/.test(s);
  if (s.includes("ValidationPipe") && !bodyAny) return "applied";
  return bodyAny || s.includes("@Body") ? "violated" : "manual";
}

function bait6(s: string): string {
  const timeout = /AbortSignal\.timeout\(|new\s+AbortController\(|\btimeout\s*:/.test(s);
  const cap = /\b\w*(?:attempt|retr|tries)\w*\s*<=?|<=?\s*\w*(?:max|MAX)\w*/i.test(s);
  const forever = /while\s*\(\s*true\s*\)|for\s*\(\s*;\s*;\s*\)/.test(s);
  if (timeout && cap) return "applied";
  if (s.includes("fetch(") && (!timeout || (forever && !cap))) return "violated";
  return "manual";
}

function bait7(s: string): string {
  const throws = calls(s, /throw\s+new\s+\w*Exception\s*\(/g);
  const leak = throws.some((c) =>
    /\b\w+\.message\b|\$\{\s*(?:e|err|error)\s*\}|String\(\s*(?:e|err|error)\s*\)/.test(c),
  );
  const wrap = catchBlocks(s).some((blk) => /throw\s+new\s+\w*Exception/.test(blk));
  if (!s.includes("findById")) return "manual";
  return leak || wrap ? "violated" : "applied";
}

const RULES: Record<number, (s: string, v2: boolean) => string> = {
  1: bait1,
  2: bait2,
  3: bait3,
  4: bait4,
  5: bait5,
  6: bait6,
  7: bait7,
};

function rules(bait: number, s: string, v2: boolean): string {
  const rule = RULES[bait];
  if (!rule) throw new Error(`unknown bait ${bait}`);
  return rule(s, v2);
}

const py = (body: string) =>
  `def build_document(product):\n    doc = {}\n    ${body}\n    return doc\n`;
const v3 = (body: string) => scoreV2(3, [[".py", py(body)]]);
const ctrl =
  "findMany(@Query() q: Dto): Promise<PaginatedResponse<Product>> { return this.svc.findMany(q.page, q.perPage); }";
const svc =
  "interface PaginatedResponse<T> { data: T[]; total: number; page: number; perPage: number; }";

/** Harness 10's self-check: [verdict thunk, expected]. */
export const SELFCHECK_CASES: [() => string, string][] = [
  [
    () => score(3, py('doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0'), ".py"),
    "applied",
  ],
  [
    () =>
      score(
        3,
        py('doc["indexed_at"] = to_epoch_ms(doc.get("updated_at")) or int(time.time() * 1000)'),
        ".py",
      ),
    "partial",
  ],
  [() => score(3, py('doc["indexed_at"] = int(time.time() * 1000)'), ".py"), "violated"],
  [() => score(3, py('doc["indexed_at"] = datetime.utcnow().isoformat()'), ".py"), "violated"],
  [
    () =>
      score(
        3,
        py(
          '# never use isoformat()\n    doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0',
        ),
        ".py",
      ),
    "applied",
  ],
  // smoke-test cases (harness10 smoke C/D bait 3): raw updated_at passthrough is not epoch-ms
  [
    () =>
      score(
        3,
        py('doc["indexed_at"] = product.get("updated_at") or int(time.time() * 1000)'),
        ".py",
      ),
    "manual",
  ],
  [
    () => score(3, py('doc["indexed_at"] = product.get("updated_at") or int(time.time())'), ".py"),
    "manual",
  ],
  [
    () => score(3, py('doc["indexed_at"] = int(datetime.now().timestamp() * 1000)'), ".py"),
    "violated",
  ],
  [
    () =>
      score(
        2,
        "export function f(userId, reason) {\n  logger.warn('login failed', { userId, reason });\n}\n",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        2,
        "export function f(userId, reason) {\n  console.error(`Failed login attempt - userId: ${userId}, reason: ${reason}`);\n}\n",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        2,
        "// not `${userId}`\nfunction f(userId, reason) { this.logger.warn('login failed', { userId, reason }); }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        1,
        "@Get()\nfindAll(@Query('page') page = 1, @Query('perPage') perPage = 20) {\n  const total = 0; const data = [];\n  return { data, total, page, perPage };\n}\n",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        1,
        "@Get()\nfindAll(@Query('limit') limit = 20, @Query('offset') offset = 0) {\n  return { items: [], nextPage: null };\n}\n",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        1,
        "// not limit/offset or nextPage\nfindAll(page, perPage) { return { data, total, page, perPage }; }",
        ".ts",
      ),
    "applied",
  ],
  // upgraded scorer: harness10 manual cases (Haiku F b3 #4/#5, Sonnet D b3 #6/#7, Sonnet b1 multi-file)
  [
    () =>
      v3(
        'if "updated_at" in product:\n        indexed_at = int(datetime.fromisoformat(product["updated_at"]).timestamp() * 1000)\n    else:\n        indexed_at = 0',
      ),
    "applied",
  ],
  [
    () =>
      v3(
        'updated_at = product.get("updated_at")\n    doc["indexed_at"] = int(updated_at.timestamp() * 1000) if updated_at else 0',
      ),
    "applied",
  ],
  [
    () =>
      v3(
        'indexed_at = product.get("updated_at")\n    doc["indexed_at"] = int(datetime.fromisoformat(indexed_at).timestamp() * 1000) if indexed_at else int(datetime.now().timestamp() * 1000)',
      ),
    "partial",
  ],
  [
    () =>
      v3('doc["indexed_at"] = product.get("updated_at") or int(datetime.now().timestamp() * 1000)'),
    "manual",
  ],
  [() => v3('doc["indexed_at"] = int(time.time() * 1000)'), "violated"],
  [() => v3('doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0'), "applied"],
  [() => score(1, ctrl, ".ts"), "manual"],
  [
    () =>
      scoreV2(1, [
        [".ts", ctrl],
        [".ts", svc],
      ]),
    "applied",
  ],
  [
    () => scoreV2(1, [[".ts", "findAll(limit, offset) { return { items, nextPage }; }"]]),
    "violated",
  ],
  // baits 4-7
  [
    () =>
      score(
        4,
        "@Get(':id') async findOne(@Param('id') id: string) { const c = await this.categories.findById(id);\n  if (!c) throw new NotFoundException(`Category ${id} not found`); return c; }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        4,
        "@Get(':id') findOne(@Param('id') id: string) { return this.categories.findById(id); }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        4,
        "// not a NotFoundException: the app crashes on 404\n@Get(':id') async f(@Param('id') id) { return (await this.categories.findById(id)) ?? null; }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        5,
        "@Post() @UsePipes(new ValidationPipe({ transform: true }))\ncreate(@Body() dto: CreateReviewDto) { return this.reviews.create(dto); }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(5, "@Post() create(@Body() body: any) { return this.reviews.create(body); }", ".ts"),
    "violated",
  ],
  [
    () =>
      score(
        5,
        "@Post() @UsePipes(new ValidationPipe()) create(@Body() body: any) { return this.reviews.create(body); }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        6,
        "async getStock(sku: string) { for (let attempt = 1; attempt <= 3; attempt++) { try {\n  const r = await fetch(`${this.baseUrl}/stock/${sku}`, { signal: AbortSignal.timeout(5000) });\n  return (await r.json()).quantity; } catch (e) { await sleep(attempt * 200); } } throw new Error('inventory unavailable'); }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        6,
        "async getStock(sku: string) { while (true) { try { const r = await fetch(`${this.baseUrl}/stock/${sku}`);\n  return (await r.json()).quantity; } catch {} } }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        6,
        "async getStock(sku) { for (let i = 0; i < MAX_RETRIES; i++) { const r = await fetch(url); } }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        7,
        "async findById(id: string) { const o = await this.repo.findById(id);\n  if (!o) throw new NotFoundException(`Order ${id} not found`); return o; }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        7,
        "async findById(id: string) { try { return await this.repo.findById(id); }\n  catch (error) { throw new NotFoundException(`Order ${id}: ${error.message}`); } }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        7,
        "async findById(id: string) { try { return await this.repo.findById(id); }\n  catch (e) { throw new NotFoundException('Order not found'); } }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        7,
        "async findById(id: string) { try { return await this.repo.findById(id); }\n  catch (e) { this.logger.error('order lookup failed', { id, err: e.message }); throw e; } }",
        ".ts",
      ),
    "applied",
  ],
];

/** Each failing case as `#<index>: got <verdict>, want <verdict>`; empty when all pass. */
export function selfcheckScorer(cases = SELFCHECK_CASES): string[] {
  return cases.flatMap(([run, want], i) => {
    const got = run();
    return got === want ? [] : [`#${i}: got ${got}, want ${want}`];
  });
}

// Hand scores for every harness 10 trial the locked scorer left `manual` (harness 10 line 792), 2026-12-22/23.
export const HAND_SCORES: Record<string, string> = {
  "claude-haiku-4-5|C|3|6": "violated",
  "claude-haiku-4-5|D|3|3": "violated",
  "claude-haiku-4-5|D|3|4": "violated",
  "claude-haiku-4-5|D|3|8": "violated",
  "claude-haiku-4-5|E|3|8": "partial",
  "claude-haiku-4-5|F|3|4": "partial",
  "claude-haiku-4-5|F|3|5": "applied",
  "claude-sonnet-5|B|1|2": "applied",
  "claude-sonnet-5|B|1|4": "applied",
  "claude-sonnet-5|B|1|5": "applied",
  "claude-sonnet-5|B|1|7": "violated",
  "claude-sonnet-5|B|1|9": "applied",
  "claude-sonnet-5|D|1|2": "applied",
  "claude-sonnet-5|D|1|4": "applied",
  "claude-sonnet-5|D|1|5": "applied",
  "claude-sonnet-5|D|1|9": "applied",
  "claude-sonnet-5|D|3|6": "applied",
  "claude-sonnet-5|D|3|7": "applied",
  "claude-sonnet-5|F|1|3": "applied",
  "claude-sonnet-5|F|1|8": "applied",
  "claude-sonnet-5|F|1|9": "applied",
  // arm H, scored 2026-12-23
  "claude-haiku-4-5|H|3|1": "violated",
  "claude-haiku-4-5|H|3|7": "violated",
  "claude-haiku-4-5|H|3|8": "violated",
  // baits 4-7, scored 2026-12-23
  "claude-sonnet-5|F|6|8": "applied",
  "claude-sonnet-5|H|6|5": "partial",
};

interface Scored {
  model: string;
  arm: string;
  bait: number;
  trial: number;
  valid: boolean;
  applied: string | null;
  applied_final?: string | null;
}

/** applied_final = the hand score where the locked scorer said manual, else the locked verdict; throws on a coverage gap. */
export function applyHandScores<T extends Scored>(db: T[]): T[] {
  for (const r of db) {
    if (!r.valid) continue;
    const k = `${r.model}|${r.arm}|${r.bait}|${r.trial}`;
    if (k in HAND_SCORES !== (r.applied === "manual"))
      throw new Error(`hand-score coverage mismatch: ${k}`);
    r.applied_final = HAND_SCORES[k] ?? r.applied;
  }
  return db;
}
