/**
 * dsh-zhilian-box — Host half.
 *
 * One loopback-only pair of endpoints for the Desktop window chrome's restart
 * control, plus a live picture of what a restart would interrupt, plus the
 * toolbox module gates (/clear, the zhilian MCP bridge) and their settings:
 *
 * - `GET  /dsh-restart-center/api/status`  — how many sessions are mid-turn and
 *   whether the plugin manager is installing or waiting for the profile lock;
 * - `POST /dsh-restart-center/api/restart` — restart the whole Desktop
 *   application (Electron shell + this Host process).
 *
 * Why the restart runs as a Windows scheduled task: every process this Host
 * starts — `detached` children, WMI-created processes, and the Host's own
 * helpers — is torn down together with the application's process tree. Task
 * Scheduler starts its process outside that tree, which is the only launch path
 * that survives the kill it is about to perform. The launcher is written to a
 * temp `.ps1` and started with `-File`: passing the same body inline through
 * `/TR` does not survive the task engine's quote re-parsing.
 *
 * Install awareness has two independent sources, because neither is sufficient
 * on its own:
 *
 * - the plugin manager's events — `plugin-manager/install-state` names each
 *   request id, phase and registry attempt, and `plugin-manager/install-log`
 *   streams pnpm output (the final chunk of a run carries `exitCode`). These
 *   cover installs started from the Plugins page and the market;
 * - the profile's own on-disk state — `package.json.lock` exists exactly while
 *   a package operation holds the profile write lock, and the manager writes
 *   `.plugin-manager/run.json` when it starts pnpm and removes it when pnpm
 *   exits. These cover a `dsh plugin install` in a terminal, which emits no
 *   request id at all, and they are what makes "queued behind another
 *   operation" visible before pnpm has printed anything.
 *
 * A restart during an install is not silently allowed: the endpoint answers 409
 * unless the caller repeats the request with `force: true`, which the Client
 * sends only after its second confirmation dialog.
 *
 * Safety:
 * - only loopback peers are answered;
 * - POST only, so a prefetch or a link cannot trigger a restart;
 * - the kill is scoped to executables under this installation root, never by
 *   image name, so a second unrelated copy of the app is untouched.
 *
 * @module dsh-zhilian-box
 */

import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createUpdater } from './updater.js';

const run = promisify(execFile);

/** Route prefix for this plugin's API. */
const API_PREFIX = '/dsh-zhilian-box/api';

/** Plugin version, read from package.json so the update check compares against the real build. */
const VERSION = (() => {
  try {
    const file = fileURLToPath(new URL('./package.json', import.meta.url));
    return String(JSON.parse(readFileSync(file, 'utf8')).version ?? 'unknown');
  } catch {
    return 'unknown';
  }
})();

/** Deterministic task name: a retry replaces its own leftovers. */
const TASK_NAME = 'DshZhilianBox';

/** An install entry older than this is treated as abandoned, not active. */
const INSTALL_STALE_MS = 30 * 60 * 1000;

/** How long after the last pnpm line a run still counts as writing. */
const PNPM_ACTIVE_MS = 25 * 1000;

/**
 * A run record older than this is an orphan left by a writer whose process died
 * mid-run, not a live pnpm.
 */
const RUN_ACTIVE_MS = INSTALL_STALE_MS;

/** Whether a request came from this machine. */
function isLoopback(req) {
  const address = req.socket?.remoteAddress ?? '';
  return (
    address === '127.0.0.1' ||
    address === '::1' ||
    address === '::ffff:127.0.0.1' ||
    address.startsWith('127.')
  );
}

/** Write one JSON response. */
function sendJson(res, status, value) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(JSON.stringify(value));
}

/** Escape a value for a single-quoted PowerShell literal. */
function psLiteral(value) {
  return `'${value.replace(/'/gu, "''")}'`;
}


// Settings-page watchers: every entry re-checks a module switch. The toolbox
// API pokes them after a flip; the clear command's registration follows.
const clearWatchers = [];

// ── toolbox settings ────────────────────────────────────────────────────────
// Restart is on by default (a low-risk convenience). /clear and the MCP module
// stay off until the user opts in from the settings page; MCP needs an
// authorization on top of the switch. Persisted under the profile home so it
// survives restarts, exactly like dsh-zhilian-api keeps its own settings.

/** Where the toolbox keeps its module switches. */
function toolboxSettingsFile() {
  return join(homedir(), '.dsh', 'storages', 'dsh-zhilian-box', 'settings.json');
}

/** Default switches for a fresh install. */
function defaultToolboxSettings() {
  return { restart: true, clear: false, mcp: false, preset: false };
}

/** Read the switches, falling back to defaults on any damage. */
function readToolboxSettings() {
  try {
    const value = JSON.parse(readFileSync(toolboxSettingsFile(), 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) {
      return defaultToolboxSettings();
    }
    return { ...defaultToolboxSettings(), ...value };
  } catch {
    return defaultToolboxSettings();
  }
}

/** Atomically persist the switches (temp file + rename). */
function writeToolboxSettings(value) {
  const file = toolboxSettingsFile();
  mkdirSync(dirname(file), { recursive: true });
  const temp = `${file}.tmp-${process.pid}-${Date.now()}`;
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}
`);
  renameSync(temp, file);
}

/**
 * Turn the observed install facts into one answer for the Client.
 *
 * `active` means pnpm is very likely writing the profile right now; `queued`
 * means an operation holds the profile lock without having produced output yet,
 * i.e. it is waiting for that lock or still preparing the run. Both postpone a
 * restart, and both stay separate so the dialog can say which one it is.
 *
 * @param input - Observed facts, all optional.
 * @param input.installs - Live manager events: phase, registry and attempt.
 * @param input.lockHeld - Whether `package.json.lock` exists in the profile.
 * @param input.runRecordAt - Epoch milliseconds of the manager's run record.
 * @param input.now - Reference time in epoch milliseconds.
 * @returns The install picture the Client renders.
 */
export function describeInstall(input = {}) {
  const now = Number.isFinite(input.now) ? input.now : Date.now();
  const installs = Array.isArray(input.installs) ? input.installs : [];
  const live = installs.filter(
    (entry) => entry.phase === 'installing' || entry.phase === 'cancelling',
  );
  const runRecordAt = Number.isFinite(input.runRecordAt) ? input.runRecordAt : 0;
  const lockHeld = input.lockHeld === true;
  const running = runRecordAt > 0 && now - runRecordAt < RUN_ACTIVE_MS;
  const active = live.length > 0 || running;
  const queued = !active && lockHeld;
  const withAttempt = live.find((entry) => (Number(entry.total) || 0) > 0);
  const withRegistry = live.find((entry) => typeof entry.registry === 'string');
  return {
    active,
    queued,
    lockHeld,
    // Where the signal came from, for the dialog's detail line.
    source: live.length > 0 ? 'manager' : running || queued ? 'profile' : null,
    count: live.length,
    cancelling: live.filter((entry) => entry.phase === 'cancelling').length,
    registry: withRegistry?.registry ?? null,
    attempt:
      withAttempt === undefined
        ? null
        : { index: Number(withAttempt.index) || 1, total: Number(withAttempt.total) || 1 },
  };
}

/**
 * The launcher body. Runs outside the app's process tree, so it can outlive the
 * kill it performs.
 * @param exePath - Absolute path of the running Electron executable.
 * @param taskName - Task name to delete before relaunching.
 * @returns PowerShell source that stops this installation and relaunches it.
 */
function launcherScript(exePath, taskName) {
  const installRoot = `${dirname(exePath)}\\`;
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    // Give the HTTP response time to reach the page before the tree dies.
    'Start-Sleep -Milliseconds 1200',
    `$exe = ${psLiteral(exePath)}`,
    `$root = ${psLiteral(installRoot)}`,
    // Delete the task first: a stale entry must never outlive a restart.
    `Unregister-ScheduledTask -TaskName ${psLiteral(taskName)} -Confirm:$false`,
    'for ($i = 0; $i -lt 60; $i++) {',
    '  $left = @(Get-CimInstance Win32_Process | Where-Object {',
    '    $_.ExecutablePath -and',
    '    ($_.ExecutablePath -eq $exe -or $_.ExecutablePath.StartsWith($root))',
    '  })',
    '  if ($left.Count -eq 0) { break }',
    '  $left | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }',
    '  Start-Sleep -Milliseconds 250',
    '}',
    'Start-Sleep -Milliseconds 600',
    // --updated makes the fresh window raise and take focus on Windows.
    'Start-Process -FilePath $exe -ArgumentList @("--updated")',
  ].join('\r\n');
}

/** Text left in place of the cleared history, so the model knows the reset happened. */
const CLEAR_NOTICE =
  '（上下文已清空。此前的对话不再发送给模型；系统提示词、工具与 MCP 服务保持不变。）';

/**
 * Derive the model-facing message from one surface event, mirroring the session
 * module's projection: a `user/message` carries its message directly, and the
 * other surface events carry it under `data.message`. Non-message events derive
 * nothing.
 * @param event - a session event, as returned by `session.eventAt`.
 * @returns The message, or null when the event produces none.
 */
function surfaceMessage(event) {
  switch (event?.type) {
    case 'user/message':
      return event.data ?? null;
    case 'system/message':
    case 'developer/message':
    case 'assistant/message':
    case 'tool/result':
      return event.data?.message ?? null;
    default:
      return null;
  }
}

/**
 * Clear the model-visible conversation history in place, keeping the system
 * prompt, the tool schemas and every MCP server.
 *
 * DSH sessions are append-only event logs, and the model sees a derived
 * `surface`: an ordered list of message events whose first node is the system
 * prompt. Compaction works by appending a `user/message` checkpoint whose
 * `surfaceOp` shadows a range of earlier nodes. Clearing uses the same seam
 * with a zero-information checkpoint:
 *
 * - node 0 is kept when it is a `system/message` — the session module refuses
 *   any replacement that covers the system prompt unless the replacement is
 *   itself a `system/message` over exactly that node;
 * - every later node is shadowed, so the next request carries the system
 *   prompt, the current tool/MCP schemas and the one notice below, nothing else;
 * - nothing is deleted: old events stay in the log and in the human
 *   transcript, which marks where the model stopped seeing them.
 *
 * A `compaction/prune` event goes immediately before the checkpoint. The
 * context-breakdown projection only subtracts a replaced range when it is
 * armed by that event's shadow price; without it the displayed message tokens
 * would stay at the old total even though the percentage (a real surface fold)
 * drops. The price is the same heuristic the meter itself uses, so the
 * breakdown and the percentage agree.
 *
 * The claim also carries any drift already present in that projection: older
 * clears written before the shadow price existed left the projection's running
 * total above the real surface, and the drift is not recoverable from the log.
 * Reading the current projection state and folding the difference into this
 * claim makes the next clear land on the true figure again.
 *
 * @param session - the agent's session, as handed to a command invocation.
 * @param tokenMeter - the host's `tokenMeter` service, for the shadow price.
 * @param projections - the `sessionProjections` registry, when available.
 * @returns How many surface nodes were shadowed and whether the system prompt stayed.
 * @throws when the session surface is unavailable or an append is rejected.
 */
export function clearContext(session, tokenMeter, projections) {
  const nodes = session?.surface?.nodes;
  if (!Array.isArray(nodes)) throw new TypeError('session surface is unavailable');
  if (nodes.length === 0) return { cleared: 0, keptSystemPrompt: false };
  const head = session.eventAt(nodes[0]);
  const keptSystemPrompt = head?.type === 'system/message';
  const shadowed = nodes.slice(keptSystemPrompt ? 1 : 0);
  if (shadowed.length === 0) return { cleared: 0, keptSystemPrompt };
  const priceOf = (seq) => {
    const message = surfaceMessage(session.eventAt(seq));
    return message === null || typeof tokenMeter?.estimateMessage !== 'function'
      ? 0
      : tokenMeter.estimateMessage(message);
  };
  const shadowedTokenCount = shadowed.reduce((sum, seq) => sum + priceOf(seq), 0);
  const surfaceTokenCount = nodes.reduce((sum, seq) => sum + priceOf(seq), 0);
  // A projection that never received the shadow price for an earlier clear is
  // still counting that history; carry the excess into this claim to heal it.
  let drift = 0;
  if (typeof projections?.stateOf === 'function') {
    try {
      const projected = Number(projections.stateOf(session, 'contextBreakdown')?.surfaceTokens);
      if (Number.isFinite(projected)) drift = projected - surfaceTokenCount;
    } catch {
      drift = 0;
    }
  }
  session.append('compaction/prune', {
    shadowedRange: { start: shadowed[0], end: shadowed.at(-1) },
    shadowedSeqs: [...shadowed],
    shadowedTokenCount: Math.max(0, shadowedTokenCount + drift),
  });
  session.append(
    'user/message',
    {
      id: randomUUID(),
      role: 'user',
      content: [{ type: 'text', text: CLEAR_NOTICE }],
      source: { kind: 'user' },
    },
    {
      surfaceOp: { op: 'replace', startSeq: shadowed[0], endSeq: shadowed.at(-1) },
      sourceEventSeqs: shadowed,
    },
  );
  return { cleared: shadowed.length, keptSystemPrompt, shadowedTokenCount };
}

// ── zhilian MCP module ───────────────────────────────────────────────────────
// The bridge files live outside the plugin (a link target survives profile
// reinstalls and holds the OAuth tokens, which must not be inside a plugin
// directory the market might purge): ~/.dsh/local-mcp/zhilian-mcp.

/** Where the MCP bridge and its tokens live. */
/** The plugin-shipped bridge dir; null when the loader hides import.meta. */
function shippedMcpDir() {
  try {
    return join(dirname(fileURLToPath(import.meta.url)), 'mcp');
  } catch {
    return null;
  }
}

/** Node executable for the bridge: the installed node first, PATH last. */
function nodeExecutable() {
  const installed = 'C:/Program Files/nodejs/node.exe';
  return existsSync(installed) ? installed : 'node.exe';
}

/**
 * Where the MCP bridge and its tokens live. A deployment from before the
 * toolbox keeps both under ~/.dsh/local-mcp/zhilian-mcp (with live tokens);
 * the plugin also ships its own copy for fresh installs. The tokens decide:
 * the bridge reads tokens.json next to itself, so it must run from the dir
 * that holds them — otherwise refresh and login talk to an empty wallet.
 */
function mcpLayout() {
  const legacy = join(homedir(), '.dsh', 'local-mcp', 'zhilian-mcp');
  const shipped = shippedMcpDir();
  const dirs = [legacy, shipped].filter(
    (dir) => typeof dir === 'string' && existsSync(join(dir, 'bridge.mjs')),
  );
  const withTokens = dirs.find((dir) => existsSync(join(dir, 'tokens.json')));
  const dir = withTokens ?? (shipped && existsSync(join(shipped, 'bridge.mjs')) ? shipped : dirs[0]);
  if (dir === undefined) {
    return { dir: null, tokensFile: null, bridge: null, login: null };
  }
  return {
    dir,
    tokensFile: join(dir, 'tokens.json'),
    bridge: join(dir, 'bridge.mjs'),
    login: join(dir, 'login.mjs'),
  };
}

/** The profile's cordis.patch.yml, which owns the mcp-zhilian bundle row. */
function profilePatchPath(profile) {
  return join(profile, 'cordis.patch.yml');
}

/** The bridge block this plugin writes; paths resolved at enable time. */
function buildMcpPatchBlock(nodeExe, bridgeFile) {
  const win = bridgeFile.split('/').join('/');
  return [
    '# zhilian-box managed (2026-11): remote MCP with OAuth bridged to stdio.',
    '- insert:',
    '    - id: mcp-zhilian',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: zhilian',
    '        transport: stdio',
    `        command: '${nodeExe}'`,
    `        args: [ '${win}' ]`,
    '        toolCallTimeoutMs: 300000',
    '        reconnect:',
    '          enabled: true',
    '          maxAttempts: 10',
  ].join('\n');
}
const MCP_BLOCK_BEGIN = '# zhilian-box managed (2026-11)';
const MCP_BLOCK_END = "          maxAttempts: 10";

/** Read the mcp module state. */
async function mcpState() {
  const layout = mcpLayout();
  const settings = readToolboxSettings();
  let authorized = false;
  let expiresAt = 0;
  if (layout.tokensFile !== null) {
    try {
      const tokens = JSON.parse(readFileSync(layout.tokensFile, 'utf8'));
      authorized = typeof tokens.access_token === 'string' && tokens.access_token !== '';
      expiresAt = Number(tokens.expires_at) || 0;
    } catch {
      /* no readable tokens yet: not authorized */
    }
  }
  let enabled = false;
  let legacyBlock = false;
  try {
    const patch = readFileSync(profilePatchPath(currentProfileDir()), 'utf8');
    enabled = patch.includes(MCP_BLOCK_BEGIN);
    // The block hand-written on 2026-11-21 predates this plugin: same
    // bundle id, no managed marker. Report it as on and let enable()
    // normalize it into a managed block on the next toggle.
    legacyBlock = !enabled && patch.includes("    - id: mcp-zhilian");
  } catch {
    /* profile patch unreadable: disabled */
  }
  return {
    ok: true,
    switch: settings.mcp === true,
    enabled,
    authorized,
    expiresAt,
    bridgeInstalled: layout.bridge !== null,
    tokensDir: layout.dir,
    legacyBlock,
  };
}
/** The profile directory this Host serves; resolved lazily by the caller. */
function currentProfileDir() {
  return profileDirForState();
}

/** Set by apply() on start: the resolved profile directory. */
let profileDirForState = () => join(homedir(), '.dsh', 'profiles', 'desktop');

/** Run one MCP management action. */
async function mcpAction(action, profile) {
  const layout = mcpLayout();
  const node = nodeExecutable();
  if (action === 'state') {
    return { status: 200, body: await mcpState() };
  }
  if (action === 'login') {
    if (process.env.DSH_ZHILIAN_BOX_TEST === '1') {
      return { status: 200, body: { ok: true, launched: false, dryRun: true } };
    }
    if (layout.login === null || !existsSync(layout.login)) {
      return { status: 500, body: { ok: false, error: `桥脚本不存在：${layout.login ?? '(插件目录缺失)'}` } };
    }
    // Detached: the browser round-trip outlives the request; the settings
    // page polls /mcp/state until tokens.json appears.
    const child = spawn(node, [layout.login], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    return { status: 200, body: { ok: true, launched: true, pid: child.pid } };
  }
  if (action === 'refresh') {
    if (layout.bridge === null || !existsSync(layout.bridge)) {
      return { status: 500, body: { ok: false, error: `桥脚本不存在：${layout.bridge ?? '(插件目录缺失)'}` } };
    }
    try {
      const { stdout } = await run(node, [layout.bridge, '--refresh'], { windowsHide: true, timeout: 30000 });
      return { status: 200, body: { ok: true, refreshed: true, output: String(stdout).slice(0, 2000) } };
    } catch (error) {
      return { status: 500, body: { ok: false, error: String(error?.message ?? error) } };
    }
  }
  if (action === 'enable' || action === 'disable') {
    const file = profilePatchPath(profile);
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      text = '';
    }
    if (action === 'enable') {
      if (text.includes(MCP_BLOCK_BEGIN)) {
        return { status: 200, body: { ok: true, already: true } };
      }
      const block = `${buildMcpPatchBlock(node, layout.bridge ?? 'mcp/bridge.mjs')}
`;
      try {
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${text.endsWith('\n') || text === '' ? text : `${text}\n`}${block}`, 'utf8');
      } catch (error) {
        return { status: 500, body: { ok: false, error: `写入 profile 补丁失败：${String(error?.message ?? error)}` } };
      }
      const next = readToolboxSettings();
      next.mcp = true;
      writeToolboxSettings(next);
      return { status: 200, body: { ok: true, enabled: true, restartRequired: true } };
    }
    // disable: remove every mcp-zhilian row from the profile patch — the
    // managed block (marker comment through its maxAttempts line) and the
    // pre-toolbox hand-written row (2026-11-21: same bundle id, no marker).
    // Without the legacy cut the old bridge survives its own "off" switch.
    // Line-based so indices never go stale when both blocks are present.
    const lines = text.split('\n');
    const managedStart = lines.findIndex((line) => line.includes(MCP_BLOCK_BEGIN));
    let managedEnd = -1;
    if (managedStart >= 0) {
      managedEnd = lines.findIndex((line, index) => index > managedStart && line.includes(MCP_BLOCK_END));
      if (managedEnd < 0) managedEnd = lines.length - 1;
    }
    const ranges = [];
    if (managedStart >= 0) ranges.push([managedStart, managedEnd]);
    lines.forEach((line, index) => {
      if (line.trim() !== '- id: mcp-zhilian') return;
      if (managedStart >= 0 && index > managedStart && index <= managedEnd) return;
      let start = index;
      while (start > 0 && lines[start - 1].trim() !== '- insert:') start -= 1;
      let end = lines.findIndex((candidate, i2) => i2 > index && candidate.includes(MCP_BLOCK_END));
      if (end < 0) end = lines.length - 1;
      ranges.push([start, end]);
    });
    if (ranges.length === 0) return { status: 200, body: { ok: true, already: true } };
    ranges.sort((a, b) => b[0] - a[0]);
    for (const [from, to] of ranges) lines.splice(from, to - from + 1);
    const out = lines.join('\n').replace(/\n{3,}/gu, '\n\n');
    try {
      writeFileSync(file, out.replace(/\n{3,}/gu, '\n\n'), 'utf8');
    } catch (error) {
      return { status: 500, body: { ok: false, error: `写入 profile 补丁失败：${String(error?.message ?? error)}` } };
    }
    const next = readToolboxSettings();
    next.mcp = false;
    writeToolboxSettings(next);
    return { status: 200, body: { ok: true, enabled: false, restartRequired: true } };
  }
  return { status: 404, body: { error: 'unknown mcp action' } };
}

// ── toolbox preset module ─────────────────────────────────────────────────
// The "常规模式" agent preset ships as presets/regular.cordis.yml and is
// activated by writing a managed block into the profile patch; it takes
// effect after a restart.

/** The plugin's own directory (the shipped mcp dir's parent). */
function pluginDir() {
  const shipped = shippedMcpDir();
  return shipped === null ? join(homedir(), '.dsh', 'local-plugins', 'dsh-zhilian-box') : dirname(shipped);
}

// ── recommended plugins ────────────────────────────────────────────────────
// The two upstream plugins this toolbox once integrated are recommended
// instead: the page shows whether they are installed and offers either a
// market search term or a paste-ready install prompt.

const RECOMMENDED = [
  {
    id: '@kenz1117/dsh-ui-usage-billing',
    title: '用量计费 · 完整版仪表盘',
    desc: '八分区用量面板：概览 / 账单 / 用量 / 趋势 / 费率 / 设置，余额对账与峰谷计价；左下角完整卡片由它提供。',
  },
  {
    id: 'deepseek-harness-zh_pro',
    title: '中文增强 · zh_pro',
    desc: '深度中文界面增强：术语本地化与界面文案整备，让整个 DSH 界面更贴合中文习惯。',
  },
  {
    id: 'dsh-context',
    title: '上下文洞察面板',
    desc: 'Context 仪表盘 + /context 命令 + Context 浏览器：查看上下文分类组成、压缩/注入事件与统计，一站式管理全生命周期。',
  },
  {
    id: 'dsh-ops',
    title: '运维工具集',
    desc: '系统与运维动作封装：shell、文件、进程等高频操作的工具插件，适合把 DSH 当工作台用。',
  },
  {
    id: 'dsh-client-auto-continue',
    title: '自动续跑',
    desc: '回合中断后自动发一条继续消息，可选自主循环；支持通知、按会话模式与子代理续跑。',
  },
];

/** Install state of the recommended plugins plus whether the market exists. */
function recommendationsState() {
  try {
    const pkg = JSON.parse(readFileSync(join(currentProfileDir(), 'package.json'), 'utf8'));
    const deps = pkg.dependencies ?? {};
    return {
      ok: true,
      market: typeof deps.dshmarket === 'string' || typeof deps['@dsh/market'] === 'string',
      plugins: RECOMMENDED.map((item) => ({
        ...item,
        installed: typeof deps[item.id] === 'string',
        version: typeof deps[item.id] === 'string' ? deps[item.id].replace(/^[^\d]*/u, '') : '',
        install: `dsh plugin add ${item.id}`,
        search: item.id,
      })),
    };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error), market: false, plugins: [] };
  }
}

/** Managed block markers for the preset rows in the profile patch. */
const PRESETS = [
  {
    key: 'regular',
    file: 'regular.cordis.yml',
    begin: '# zhilian-box preset managed (2026-11) — 常规模式（智连工具箱）',
    end: '# zhilian-box preset end',
  },
  {
    key: 'full',
    file: 'full.cordis.yml',
    begin: '# zhilian-box full-preset managed (2026-12) — 全权模式（智连工具箱）',
    end: '# zhilian-box full-preset end',
  },
];

/** The preset module state, one row per shipped preset. */
function presetState() {
  let text = '';
  try {
    text = readFileSync(profilePatchPath(currentProfileDir()), 'utf8');
  } catch {
    /* unreadable: all off */
  }
  return { ok: true, presets: PRESETS.map((p) => ({ key: p.key, enabled: text.includes(p.begin) })) };
}

/** Enable/disable writes or cuts one managed preset block. */
function presetAction(action, key) {
  const preset = PRESETS.find((p) => p.key === key);
  if (preset === undefined) return { status: 404, body: { error: `unknown preset: ${String(key)}` } };
  const file = profilePatchPath(currentProfileDir());
  let text = '';
  try { text = readFileSync(file, 'utf8'); } catch { /* may not exist yet */ }
  const present = text.includes(preset.begin);
  if (action === 'enable') {
    if (present) return { status: 200, body: { ok: true, already: true } };
    let presetYaml;
    try {
      presetYaml = readFileSync(join(pluginDir(), 'presets', preset.file), 'utf8');
    } catch {
      return { status: 500, body: { ok: false, error: '预设文件缺失' } };
    }
    const block = `${preset.begin}\n${presetYaml.trimEnd()}\n${preset.end}\n`;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, `${text.endsWith('\n') || text === '' ? text : `${text}\n`}\n${block}`, 'utf8');
    } catch (error) {
      return { status: 500, body: { ok: false, error: `写入 profile 补丁失败：${String(error?.message ?? error)}` } };
    }
    return { status: 200, body: { ok: true, enabled: true, restartRequired: true } };
  }
  if (action === 'disable') {
    if (!present) return { status: 200, body: { ok: true, already: true } };
    const lines = text.split('\n');
    const from = lines.findIndex((line) => line.includes(preset.begin));
    const to = lines.findIndex((line, index) => index > from && line.includes(preset.end));
    lines.splice(from, (to >= 0 ? to : lines.length - 1) - from + 1);
    const out = lines.join('\n').replace(/\n{3,}/gu, '\n\n');
    try {
      writeFileSync(file, out, 'utf8');
    } catch (error) {
      return { status: 500, body: { ok: false, error: `写入 profile 补丁失败：${String(error?.message ?? error)}` } };
    }
    return { status: 200, body: { ok: true, enabled: false, restartRequired: true } };
  }
  return { status: 404, body: { error: 'unknown preset action' } };
}
export const name = 'dsh-zhilian-box';

export const inject = ['webServer'];

/**
 * Register the restart endpoints on the harness web server.
 * @param ctx - Host context carrying `webServer`, `agents`, `profileContext` and
 * the plugin manager's events.
 */
export function apply(ctx) {
  profileDirForState = () => {
    const candidates = [
      ctx.get('pluginManager')?.profile?.dir,
      ctx.get('profileContext')?.dir,
      process.env.DSH_PROFILE_DIR,
      join(homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE ?? 'desktop'),
    ];
    for (const candidate of candidates) {
      if (typeof candidate === 'string' && candidate !== '' && existsSync(join(candidate, 'package.json'))) {
        return candidate;
      }
    }
    return candidates[3];
  };

  /** Live install requests, keyed by the manager's request id. */
  const installs = new Map();

  /** Last pnpm line seen for this profile, whichever caller produced it. */
  let lastPnpm = { at: 0, active: false };

  ctx.on('plugin-manager/install-state', (progress) => {
    const id = String(progress?.requestId ?? '');
    if (id === '') return;
    if (progress.phase === 'applying') {
      // pnpm is done; the bundle is being activated, which is not an install.
      installs.delete(id);
      return;
    }
    const attempt = progress.attempt;
    installs.set(id, {
      phase: progress.phase,
      since: installs.get(id)?.since ?? Date.now(),
      registry: typeof attempt?.registry === 'string' ? attempt.registry : null,
      index: Number(attempt?.index) || 0,
      total: Number(attempt?.total) || 0,
    });
  });

  ctx.on('plugin-manager/install-log', (chunk) => {
    const finished = typeof chunk?.exitCode === 'number' || chunk?.exitCode === null;
    lastPnpm = { at: Date.now(), active: !finished };
  });

  ctx.on('plugin-manager/changed', () => {
    // A completed operation drained the queue it owned; nothing it started can
    // still be installing.
    installs.clear();
    lastPnpm = { at: 0, active: false };
  });

  /** The profile directory this Host serves, from the service or the launch env. */
  const profileDir = () => {
    const candidates = [
      ctx.get('pluginManager')?.profile?.dir,
      ctx.get('profileContext')?.dir,
      process.env.DSH_PROFILE_DIR,
      join(homedir(), '.dsh', 'profiles', process.env.DSH_PROFILE ?? 'desktop'),
    ];
    for (const candidate of candidates) {
      if (typeof candidate !== 'string' || candidate === '') continue;
      if (existsSync(join(candidate, 'package.json'))) return candidate;
    }
    return typeof candidates[2] === 'string' && candidates[2] !== '' ? candidates[2] : candidates[3];
  };

  /** Whether a package operation currently holds the profile write lock. */
  const lockHeld = () => existsSync(join(profileDir(), 'package.json.lock'));

  /**
   * The run record the manager writes when it starts pnpm and removes when it
   * exits, whatever started that run — the Plugins page, the market, or a `dsh
   * plugin install` in a terminal, which emits no request id at all.
   * @returns Epoch milliseconds of the record, or 0 when no run is recorded.
   */
  const lastManagerLogAt = () => {
    try {
      return statSync(join(profileDir(), '.plugin-manager', 'run.json')).mtimeMs;
    } catch {
      return 0;
    }
  };

  /** Drop entries whose owner vanished mid-operation. */
  const pruneInstalls = () => {
    const now = Date.now();
    for (const [id, entry] of installs) {
      if (now - entry.since > INSTALL_STALE_MS) installs.delete(id);
    }
  };

  /** Describe install activity for the Client. */
  const installState = () => {
    pruneInstalls();
    const now = Date.now();
    if (lastPnpm.active && now - lastPnpm.at > PNPM_ACTIVE_MS) lastPnpm.active = false;
    return describeInstall({
      installs: [...installs.values()],
      lockHeld: lockHeld(),
      runRecordAt: Math.max(lastManagerLogAt(), lastPnpm.active ? lastPnpm.at : 0),
      now,
    });
  };

  /** Live sessions that are mid-turn, as short ids for display. */
  const runningSessions = () => {
    const agents = ctx.get('agents');
    if (agents === undefined) return [];
    return agents
      .list()
      .filter((agent) => agent.status === 'running')
      .map((agent) => String(agent.id).replace(/^session-/u, '').slice(0, 8));
  };

  /**
   * Restart the whole application through Task Scheduler, which is the only
   * launch path that survives this process being killed.
   */
  const restart = async (res) => {
    const exe = process.execPath;
    if (!exe) {
      sendJson(res, 500, { error: '无法确定当前应用的可执行文件路径' });
      return;
    }
    const scriptPath = join(tmpdir(), 'dsh-zhilian-box-launch.ps1');
    try {
      writeFileSync(scriptPath, launcherScript(exe, TASK_NAME), 'utf8');
    } catch (error) {
      sendJson(res, 500, { error: `无法写入重启脚本：${String(error?.message ?? error)}` });
      return;
    }
    const command = `powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "${scriptPath}"`;
    try {
      await run(
        'schtasks.exe',
        ['/Create', '/TN', TASK_NAME, '/TR', command, '/SC', 'ONCE', '/ST', '00:00', '/F'],
        { windowsHide: true, timeout: 15000 },
      );
      await run('schtasks.exe', ['/Run', '/TN', TASK_NAME], { windowsHide: true, timeout: 15000 });
    } catch (error) {
      sendJson(res, 500, { error: `无法安排重启：${String(error?.message ?? error)}` });
      return;
    }
    sendJson(res, 200, { restarting: true, executable: exe });
  };

  /** Read the module switches a settings-page POST carries. */
  const readModules = (req) =>
    new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        if (body.length > 4096) resolve({});
      });
      req.on('end', () => {
        try {
          const parsed = JSON.parse(body === '' ? '{}' : body);
          resolve(parsed === null || typeof parsed !== 'object' ? {} : parsed);
        } catch {
          resolve({});
        }
      });
      req.on('error', () => resolve({}));
    });

  /** Read whether the caller already confirmed an interruption. */
  const readForce = (req) =>
    new Promise((resolve) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
        // A confirmation body is tiny; anything larger is not ours.
        if (body.length > 4096) resolve(false);
      });
      req.on('end', () => {
        try {
          resolve(JSON.parse(body === '' ? '{}' : body).force === true);
        } catch {
          resolve(false);
        }
      });
      req.on('error', () => resolve(false));
    });

  const updater = createUpdater(name, VERSION);

  const handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (!isLoopback(req)) {
      sendJson(res, 403, { error: '仅允许本机访问' });
      return;
    }
    const route = url.pathname.slice(API_PREFIX.length);
    if (route === '/settings') {
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      sendJson(res, 200, { ok: true, modules: readToolboxSettings(), now: Date.now() });
      return;
    }
    if (route === '/settings/modules') {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' });
        res.end();
        return;
      }
      const body = await readModules(req);
      const allowed = new Set(['clear', 'mcp', 'preset']);
      const next = readToolboxSettings();
      // Apply every switch the caller sent, provided it is one we own.
      for (const key of Object.keys(body)) {
        if (allowed.has(key)) {
          next[key] = body[key] === true;
        }
      }
      writeToolboxSettings(next);
      // Live effect for /clear: register or withdraw the command now. The MCP
      // switch only writes the profile patch; a restart applies it.
      for (const watcher of clearWatchers) {
        try { watcher(); } catch { /* a broken watcher never blocks the flip */ }
      }
      sendJson(res, 200, { ok: true, modules: next, restartedModules: [...allowed] });
      return;
    }
    if (route.startsWith('/mcp/')) {
      const action = route.slice('/mcp/'.length);
      if (req.method !== 'GET' && action === 'state') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      if (req.method !== 'POST' && action !== 'state') {
        res.writeHead(405, { allow: 'POST' });
        res.end();
        return;
      }
      let result;
      try {
        result = await mcpAction(action, profileDir());
      } catch (error) {
        result = { status: 500, body: { ok: false, error: String(error?.message ?? error) } };
      }
      sendJson(res, result.status, result.body);
      return;
    }
    if (route === '/preset/state') {
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      sendJson(res, 200, presetState());
      return;
    }
    if (route === '/preset/enable' || route === '/preset/disable') {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' });
        res.end();
        return;
      }
      const action = route.slice('/preset/'.length);
      const body = await readModules(req).catch(() => ({}));
      const key = typeof body?.preset === 'string' ? body.preset : 'regular';
      const result = presetAction(action, key);
      sendJson(res, result.status, result.body);
      return;
    }
    if (route === '/recommendations') {
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      sendJson(res, 200, recommendationsState());
      return;
    }
    if (route === '/status') {
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      const running = runningSessions();
      sendJson(res, 200, {
        ok: true,
        running: running.length,
        runningSessions: running,
        install: installState(),
        now: Date.now(),
      });
      return;
    }
    if (route === '/update/state') {
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET' });
        res.end();
        return;
      }
      const check = await updater
        .check(url.searchParams.get('force') === '1')
        .catch((error) => ({ error: String(error?.message ?? error) }));
      sendJson(res, 200, {
        ok: true,
        version: VERSION,
        latest: check.latest ?? null,
        available: updater.available(),
        error: check.error ?? '',
        cached: check.cached === true
      });
      return;
    }
    if (route === '/update/install') {
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST' });
        res.end();
        return;
      }
      await readForce(req);
      const result = await updater.update(ctx.get('pluginManager'));
      sendJson(res, result.ok ? 200 : 400, { ok: result.ok, ...result });
      return;
    }
    if (route !== '/restart') {
      sendJson(res, 404, { error: 'unknown route' });
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' });
      res.end();
      return;
    }
    // A confirmed interruption is deliberate; an unconfirmed one is not, so a
    // direct API call can never discard a turn or break an install by accident.
    const force = await readForce(req);
    const running = runningSessions();
    const install = installState();
    if (!force && (running.length > 0 || install.active || install.queued)) {
      sendJson(res, 409, {
        error:
          running.length > 0
            ? `${String(running.length)} 个会话正在生成中，重启会中断它们`
            : '插件正在安装或排队，重启会打断安装',
        running: running.length,
        install,
      });
      return;
    }
    try {
      await restart(res);
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: String(error?.message ?? error) });
    }
  };

  // `/clear` lives beside the restart UI: the same "get back to a clean state"
  // need, but scoped to one conversation instead of the whole application.
  // It is an opt-in module: the command only exists while its switch is on,
  // and flipping the switch from the settings page (or by hand-editing the
  // settings file plus a restart) re-registers or withdraws it live.
  ctx.inject(['commands', 'tokenMeter'], (scope) => {
    let unregister = null;
    const definition = () => ({
      name: 'clear',
      description:
        'Clear the conversation context, keeping the system prompt, tools and MCP servers',
      handler: (invocation) => {
        if (invocation.agent.status === 'running') {
          return { kind: 'error', text: '有回复正在生成，等这一轮结束后再清空。' };
        }
        try {
          const result = clearContext(
            invocation.agent.session,
            scope.tokenMeter,
            scope.get('sessionProjections'),
          );
          return result.cleared === 0
            ? { kind: 'success', text: '当前没有可清空的对话历史。' }
            : {
                kind: 'success',
                text: `已清空 ${String(result.cleared)} 条模型可见历史；系统提示词、工具与 MCP 保留。`,
              };
        } catch (error) {
          return { kind: 'error', text: `清空失败：${String(error?.message ?? error)}` };
        }
      },
    });
    const sync = () => {
      const enabled = readToolboxSettings().clear === true;
      if (enabled && unregister === null) {
        unregister = scope.commands.register(definition());
      } else if (!enabled && unregister !== null) {
        unregister();
        unregister = null;
      }
    };
    sync();
    // The toolbox API (settings page) and any restart re-run this watcher.
    const watcher = sync;
    clearWatchers.push(watcher);
    scope.effect(
      () => () => {
        const index = clearWatchers.indexOf(watcher);
        if (index >= 0) clearWatchers.splice(index, 1);
      },
      'dsh-zhilian-box: clear watch cleanup',
    );
  });

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler,
      }),
    'dsh-zhilian-box: restart API',
  );

  // One manifest read a day (plus the page's own reads); the install itself
  // only runs when the user asks for it from the page.
  const updateTimer = setInterval(() => {
    void updater.check().catch(() => {});
  }, 6 * 60 * 60 * 1000);
  updateTimer.unref?.();
  void updater.check().catch(() => {});
}

export default { name, inject, apply };