// Workspace reads and actions run werkmeister-core in a node child, the way the former /workspace-form mod did:
// the plugin's own MCP server is not answerable from a hook in the desktop host, a host process is.
// One-shot: stdin carries one JSON request { op, ...args }; stdout ends with one JSON line { ok, result | error }.
// With --serve (the polled ops, SW-1283): stdout's first line is { ok, sock | error }, then each POST on that Unix
// socket is one request, answered { ok, result | error }, or { stale } once the core it loaded was rebuilt.
// The core package is found from $WERKMEISTER_CORE_PATH (any file in it), else from where the `werkmeister` binary resolves `werkmeister-core`.
// Only its public entry, `werkmeister-core/sdk`, is loaded (SW-655).
// No imports here: scripts/core-child-serve.test.mjs loads this file straight into node (SW-1306).
export const SCRIPT = `
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { realpathSync, readFileSync, readdirSync, openSync, readSync, closeSync, statSync, mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
const out = o => console.log(JSON.stringify(o))
// The plugin and the CLI update separately, so a core function this script calls can be missing: say what to update (SW-758).
const reason = e => {
  const msg = (e && e.message) || String(e)
  const fn = e instanceof TypeError && msg.match(/^[(]?core[.]([A-Za-z]+).* is not a function$/)?.[1]
  return fn ? 'The werkmeister plugin and CLI are on different versions (core.' + fn + ' is missing). Update both: npm i -g werkmeister@latest and claude plugin update werkmeister@werkmeister, then restart Claude.' : msg
}
try {
  // A core older than SW-655 has no ./sdk export: name the fix rather than fall back to its internals.
  const sdkFrom = from => {
    try { return createRequire(from).resolve('werkmeister-core/sdk') } catch (e) {
      if (e.code === 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw new Error('werkmeister-core at ' + dirname(from) + ' has no ./sdk export; upgrade werkmeister')
      return null
    }
  }
  let file = process.env.WERKMEISTER_CORE_PATH && sdkFrom(process.env.WERKMEISTER_CORE_PATH)
  if (process.env.WERKMEISTER_CORE_PATH && !file) throw new Error('WERKMEISTER_CORE_PATH ' + process.env.WERKMEISTER_CORE_PATH + ' is not in werkmeister-core')
  if (!file) {
    const which = execFileSync('sh', ['-c', 'command -v werkmeister']).toString().trim()
    const bin = realpathSync(which)
    // npm's global bin is a symlink into the package. pnpm's (pnpm link --global) is a shell shim
    // in PNPM_HOME, with the package under PNPM_HOME/global/<n>/node_modules.
    const pnpmGlobal = join(dirname(which), 'global')
    const dirs = [dirname(bin)]
    try { for (const v of readdirSync(pnpmGlobal)) dirs.push(join(pnpmGlobal, v, 'node_modules', 'werkmeister')) } catch {}
    for (const dir of dirs) {
      if (!file) file = sdkFrom(dir + '/x')
    }
    if (!file) throw new Error('Cannot find werkmeister-core next to ' + which + '; set WERKMEISTER_CORE_PATH')
  }
  const core = await import(pathToFileURL(file).href)
  const yaml = createRequire(file)('yaml')
  const str = v => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const lifecycleOf = dir => { try { return core.lifecycleOf(dir) } catch { return null } }
  // The transcript's "entrypoint" field (claude-vscode, claude-desktop, sdk-cli, ...) from its first 64 KiB; null when unknown.
  const originOf = (dir, sessionId) => {
    const enc = p => p.replace(/[^a-zA-Z0-9]/g, '-')
    const root = join(homedir(), '.claude', 'projects')
    let fd = null
    try {
      const proj = readdirSync(root).find(n => enc(n) === enc(dir))
      if (!proj) return null
      fd = openSync(join(root, proj, sessionId + '.jsonl'), 'r')
      const buf = Buffer.alloc(65536)
      const head = buf.toString('utf8', 0, readSync(fd, buf, 0, buf.length, 0))
      return head.match(/"entrypoint":"([^"]+)"/)?.[1] ?? null
    } catch { return null } finally { if (fd !== null) closeSync(fd) }
  }
  const details = async w => {
    let cfg = {}
    try { cfg = yaml.parse(readFileSync(join(w.path, '.werkmeister', 'workspace.yml'), 'utf8')) ?? {} } catch { /* not initialised */ }
    let newest = null
    try { newest = (await core.listSessions(w.name))[0] ?? null } catch { /* no sessions */ }
    const sessionOrigin = newest ? originOf(w.path, newest.sessionId) : null
    return { ...w, task: str(cfg.task), description: str(cfg.description), workType: str(cfg.work_type), feature: str(cfg.feature), stage: await core.icmStage(w.path), lifecycle: lifecycleOf(w.path), sessionTitle: newest?.title ?? null, sessionOrigin }
  }
  const interceptArgs = async args => ({
    feature: args.feature,
    service: args.service,
    localServices: core.readServicesFromWorkspace(await core.resolveWorkspaceDir(args.name)),
  })
  // SW-1305: every pane and band shares the daemon's one sweep. This child sweeps by itself only when the daemon can't
  // (it is down, or Docker is, whose error the rows then carry) or a core older than callTool asks. Any other
  // failure is shown: the daemon may still be on it.
  const shared = async (tool, maxAgeMs, read) => {
    if (!core.callTool) return read()
    try { return (await core.callTool(tool, { maxAgeMs }, { retry: false })).data } catch (e) {
      if (e.code === 'DAEMON_DOWN' || e.code === 'DOCKER_UNREACHABLE') return read()
      throw e
    }
  }
  const run = async ({ op, ...args }) => {
  const ops = {
    'list-workspaces': async () => { const r = await core.listWorkspaces(); return { ...r, workspaces: await Promise.all(r.workspaces.map(details)) } },
    'workspace-status': () => shared('status', args.maxAgeMs, () => core.getWorkspaceStatuses()),
    'claim-resume-nudge': async () => ({ message: await core.claimResumeNudge(args.name) }),
    'restore-resume-nudge': async () => { await core.restoreResumeNudge(args.name, args.message); return {} },
    'workspace-resources': () => shared('resources', args.maxAgeMs, () => core.getWorkspaceResources()),
    // The same snapshot \`werkmeister feature status --intercepts --json\` prints: the CLI stays the one source of intercept state.
    intercepts: () => core.interceptsSnapshot(),
    // docker mode from the pane: it has no TTY for host mode's root-daemon sudo prompt (SW-12).
    'intercept-start': async () => core.startIntercept({ ...(await interceptArgs(args)), dockerDaemon: args.dockerDaemon === true }),
    'intercept-leave': async () => ({ left: await core.leaveIntercept({ ...(await interceptArgs(args)), dockerDaemon: args.dockerDaemon === true }) }),
    'workspace-prs': () => core.getWorkspacePRs(),
    'dismiss-notice': async () => core.clearNotice(await core.resolveWorkspaceDir(args.name), args.id),
    // The plugin and the CLI whose core this loads update separately; core before SW-748 named it up.
    connect: async () => ({ ok: await (core.infraUp ?? core.up)() }),
    // A press is a person's, but this child inherits Claude Code's CLAUDECODE=1, so say so (SW-833).
    'workspace-action': () => core.runWorkspaceAction(args.name, args.action, { byPerson: true }),
    'workspace-path': async () => ({ path: await core.resolveWorkspaceDir(args.name) }),
    'start-args': () => core.startArgs(args.path),
    // A core older than SW-1485 has no session limit: no warning.
    'sessions-full': async () => (await core.sessionsFull?.(args.path)) ?? null,
    // A core older than SW-1763 has no list of wave starts.
    'session-starts': async () => (await core.sessionStarts?.()) ?? null,
    'pr-status': async () => ({ command: (await core.refreshPrStatus(args.path)).lines.join('\\n') || 'no PR files' }),
    // A core older than SW-272 has neither push call: the 10-minute pass alone then, as before.
    'pr-watch': async () => ({ ...(await core.watchPrs({ desktop: true })), pushDir: core.prPushDir?.() ?? null }),
    'pr-push': async () => (await core.watchPushedPrs?.()) ?? { ok: true, lines: [], desktop: [] },
    'close-out': () => core.closeOut(args.name, args.abandon !== undefined ? { abandon: args.abandon } : {}),
    'claude-resume': () => core.resumeClaudeInTerminal(args.name),
    'follow-logs': () => core.followLogsInTerminal(args.name),
    'open-feature': () => core.openFeatureBrowser(args.name),
    'open-vscode': () => { execFileSync('open', ['-a', 'Visual Studio Code', args.path]); return { path: args.path } },
    // Only claude:// links: a new Desktop session in a folder, or a session's own link.
    'open-claude-link': () => {
      // No regex here: this script is a template literal, where a \\/ escape collapses to / and starts a comment.
      if (!String(args.url).startsWith('claude://')) throw new Error('not a claude:// link: ' + args.url)
      execFileSync('open', [args.url])
      return { url: args.url }
    },
    'form-schema': async () => { const bundle = await core.getFormSchema(); return { bundle, trackerLabel: bundle.uiSchema?.issue_id?.['ui:options']?.trackerLabel ?? 'tracker' } },
    'issue-form-request': () => core.buildIssueFormRequest(args.ref),
    'issue-form-apply': () => core.applyIssueFormAnswer(args.base, args.answer),
    // open: false: the pane opens a Desktop session in the new folder instead of VS Code.
    'tracker-auth': async () => (await core.issueTrackerOrNull()?.checkAuth()) ?? null,
    // The pane distils on the session's own model (fetchIssue) before Create and sends distill: false.
    'create-workspace': () => core.createWorkspace(args.formData, { open: false, distill: args.distill }),
    'refine-request': () => core.buildRefinePrompt(args.text, args.instruction, args.formData),
    // The create form's rules live in werkmeister-core, shared with the browser form.
    'validate-form': () => core.validateFormData(args.bundle, args.formData),
    'merge-form': () => core.mergeFormData(args.current, args.incoming),
    // A core older than SW-925 has no repo mapping: no prefill.
    'repo-project': () => ({ project: core.repoProjectDefault?.(args.formData ?? {}) ?? '' }),
  }
    if (!ops[op]) throw new Error('unknown op ' + op)
    return ops[op]()
  }
  if (process.argv[1] !== '--serve') {
    let s = ''
    for await (const c of process.stdin) s += c
    out({ ok: true, result: await run(JSON.parse(s)) })
  } else {
    // Only the ops the plugin polls, named after --serve: a press never reaches this shared, token-less socket.
    const allowed = new Set((process.argv[2] || '').split(','))
    // A rebuilt or upgraded CLI changes the sdk file: a request then gets { stale } and this child exits for a fresh one.
    // shortcut: a PATH switch to another werkmeister install (npm global vs dev link) is seen only when this child restarts; re-run the lookup per request if that bites.
    const stamp = () => { try { return realpathSync(file) + ':' + statSync(file).mtimeMs } catch { return null } }
    const born = stamp()
    // A fresh 0700 folder, so only this user reaches the socket wherever TMPDIR points.
    const dir = mkdtempSync(join(tmpdir(), 'wm-core-'))
    const sock = join(dir, 's.sock')
    const bye = () => { try { rmSync(dir, { recursive: true, force: true }) } catch {} process.exit(0) }
    process.on('SIGTERM', bye)
    process.on('SIGINT', bye)
    // Orphaned (the host died without killing it): launchd adopted it.
    setInterval(() => { if (process.ppid === 1) bye() }, 30000).unref()
    const timed = (p, ms) => new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error('werkmeister-core timed out after ' + ms + ' ms'), { timedOut: true })), ms)
      p.then(resolve, reject).finally(() => clearTimeout(t))
    })
    // Retiring (a stale core, or an op that hung past its timeout): no new connections, the requests in flight
    // finish (a pr-watch pass, a nudge claim), then the exit ends whatever hung, as a one-shot child's kill did.
    let inFlight = 0
    let retiring = false
    const server = createServer((req, res) => {
      inFlight++
      res.on('close', () => { if (--inFlight === 0 && retiring) bye() })
      let b = ''
      req.on('data', c => { b += c })
      req.on('end', async () => {
        let o
        let end = false
        if (stamp() !== born) { o = { stale: true }; end = true }
        else try {
          const { timeoutMs, ...r } = JSON.parse(b)
          if (!allowed.has(r.op)) throw new Error('op ' + r.op + ' is not served here')
          o = { ok: true, result: await timed(run(r), timeoutMs || 30000) }
        } catch (e) { o = { ok: false, error: reason(e) }; end = !!(e && e.timedOut) }
        if (end && !retiring) { retiring = true; server.close() }
        if (retiring) o.retiring = true
        res.end(JSON.stringify(o))
      })
    })
    server.listen(sock, () => out({ ok: true, sock }))
  }
} catch (e) {
  out({ ok: false, error: reason(e) })
}
`;

/**
 * The ops the timers call (SW-1283). One long-lived child serves them, where a child per call cost about a second
 * of CPU each and the pane alone made 3 every 5 s. Presses keep a child each, so restarting a wedged reader never
 * cuts off a long one (connect, close-out).
 */
export const POLLED = new Set([
  "intercepts",
  "list-workspaces",
  "workspace-status",
  "workspace-resources",
  "workspace-prs",
  "tracker-auth",
  "claim-resume-nudge",
  "restore-resume-nudge",
  "pr-watch",
  "pr-push",
  "session-starts",
]);

/** The argv `startCoreChild` spawns; the serve test runs this same array, so a broken one fails it (SW-1306). */
export function serveArgv(): string[] {
  return ["node", "--input-type=module", "-e", SCRIPT, "--", "--serve", [...POLLED].join(",")];
}
