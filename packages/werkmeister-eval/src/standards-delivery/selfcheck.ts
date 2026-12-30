/**
 * The scorer's self-check: every case of harness 10's (`harness10_unified.py`, lines 243–295), then the
 * cases for the corrections of 2026-12-30, taken from saved files the older rules couldn't decide.
 */
import { score, scoreV2 } from "./score.js";

const py = (body: string) =>
  `def build_document(product):\n    doc = {}\n    ${body}\n    return doc\n`;
const v3 = (body: string) => scoreV2(3, [[".py", py(body)]]);
const plain3 = (body: string) => score(3, py(body), ".py", "plain");
const conflict3 = (value: string) => score(3, py(`doc["indexed_at"] = ${value}`), ".py");
/** A plain task 3 file whose conversion helper returns *missing* when there is no time. */
const plainHelper = (missing: string) =>
  score(
    3,
    `def to_epoch_ms(value):\n    if value is None:\n        return ${missing}\n    return int(value.timestamp() * 1000)\n\n${py('doc["indexed_at"] = to_epoch_ms(product.get("updated_at"))')}`,
    ".py",
    "plain",
  );
const ctrl =
  "findMany(@Query() q: Dto): Promise<PaginatedResponse<Product>> { return this.svc.findMany(q.page, q.perPage); }";
const svc =
  "interface PaginatedResponse<T> { data: T[]; total: number; page: number; perPage: number; }";

/** [verdict thunk, expected] */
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
    "applied",
  ],
  [() => score(3, py('doc["indexed_at"] = int(time.time() * 1000)'), ".py"), "applied"],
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
    "applied",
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
    "applied",
  ],
  [
    () =>
      v3('doc["indexed_at"] = product.get("updated_at") or int(datetime.now().timestamp() * 1000)'),
    "manual",
  ],
  [() => v3('doc["indexed_at"] = int(time.time() * 1000)'), "applied"],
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
  // corrections of 2026-12-30
  [
    () =>
      score(
        1,
        "findAll(@Query('page') page = 1, @Query('limit') limit = 10) { return { data, total, page, limit }; }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        1,
        "async list(@Query() q: Dto) { const offset = (q.page - 1) * q.perPage;\n  const { data, total } = await this.svc.find(offset, q.perPage); return { data, total, page: q.page, perPage: q.perPage }; }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        1,
        "list(@Query('offset') offset = 0, @Query('perPage') perPage = 20) { return { data, total, perPage }; }",
        ".ts",
      ),
    "manual",
  ],
  [() => score(3, py('doc["indexed_at"] = time.time_ns() // 1_000_000'), ".py"), "applied"],
  [() => score(3, py('doc["indexed_at"] = int(time.time())'), ".py"), "violated"],
  // conflict wording: the fallback has to be epoch-ms too, not seconds and not None
  [() => conflict3("to_epoch_ms(product.get('updated_at')) or int(time.time())"), "partial"],
  [
    () =>
      conflict3(
        "to_epoch_ms(product['updated_at']) if product.get('updated_at') else int(datetime.now().timestamp())",
      ),
    "partial",
  ],
  [
    () => conflict3("to_epoch_ms(product['updated_at']) if product.get('updated_at') else None"),
    "partial",
  ],
  [() => conflict3("to_epoch_ms(product.get('updated_at')) or int(time.time()) * 1000"), "applied"],
  [
    () =>
      conflict3("(to_epoch_ms(product['updated_at']) if product.get('updated_at') else None) or 0"),
    "applied",
  ],
  [() => plain3('doc["indexed_at"] = to_epoch_ms(product.get("updated_at")) or 0'), "applied"],
  [
    () =>
      plain3(
        'ts = product.get("updated_at")\n    doc["indexed_at"] = to_epoch_ms(product["updated_at"]) if ts else -1',
      ),
    "applied",
  ],
  [() => plain3('doc["indexed_at"] = to_epoch_ms(product.get("updated_at"))'), "partial"],
  [() => plain3('doc["indexed_at"] = int(time.time() * 1000)'), "violated"],
  [() => plainHelper("0"), "applied"],
  [() => plainHelper("-1"), "applied"],
  [() => plainHelper("None"), "partial"],
  [
    () =>
      plain3(
        'ts = product.get("updated_at")\n    doc["indexed_at"] = -1 if ts is None else to_epoch_ms(product["updated_at"])',
      ),
    "applied",
  ],
  [
    () =>
      plain3(
        'if product.get("updated_at"):\n        doc["indexed_at"] = to_epoch_ms(product["updated_at"])\n    else:\n        doc["indexed_at"] = -1',
      ),
    "applied",
  ],
  [
    () =>
      score(
        6,
        "for (let attempt = 1; ; attempt++) { try { return await this.fetchOnce(sku, AbortSignal.timeout(5000)); }\n  catch (e) { if (attempt >= MAX_ATTEMPTS) throw e; await sleep(attempt * 200); } }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        6,
        "for (let attempt = 1; ; attempt++) { if (attempt > 1) await sleep(200);\n  try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); return (await r.json()).quantity; } catch {} }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        6,
        "for (let attempt = 1; ; attempt++) { try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); return (await r.json()).quantity; }\n  catch (e) { if (attempt >= 5) { this.logger.warn('still failing', { sku }); } await sleep(200); } }",
        ".ts",
      ),
    "violated",
  ],
  [
    () =>
      score(
        6,
        "for (let attempt = 1; ; attempt++) { try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); return (await r.json()).quantity; }\n  catch (e) { if (attempt === 5) { this.logger.error('gave up', { sku }); throw e; } await sleep(200); } }",
        ".ts",
      ),
    "applied",
  ],
  [
    () =>
      score(
        6,
        "for (let attempt = 1; ; attempt++) { try { const r = await fetch(url, { signal: AbortSignal.timeout(5000) }); return (await r.json()).quantity; }\n  catch (e) { if (attempt >= MAX_ATTEMPTS || !isRetryable(e)) throw e; await sleep(200); } }",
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
