/**
 * Offline harness for the dsh-zhilian-box Host half.
 *
 * A Host module is not hot-replaced inside a running app, so the route
 * behaviour is exercised here against a fake Cordis context: `webServer.register`
 * captures the handler, `agents` reports live sessions, `pluginManager` carries
 * the profile directory, and `on` records the load-bearing event listeners.
 *
 * The launcher itself is deliberately not exercised: it kills this process tree.
 * Only the gates in front of it are asserted.
 *
 * Run with: node restart-control/_harness.mjs
 */

import { existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

const profile = join(tmpdir(), `dsh-rc-harness-${String(process.pid)}`);
mkdirSync(join(profile, '.plugin-manager'), { recursive: true });
writeFileSync(join(profile, 'package.json'), '{}\n');


// Reset the toolbox switches to defaults before and after: the module reads
// the real user storage, so a leftover 'clear: true' from a previous run
// would both fail the first assertion and leave the user's switches flipped.
const USER_SETTINGS = join(homedir(), '.dsh', 'storages', 'dsh-zhilian-box', 'settings.json');
const DEFAULT_SWITCHES = { restart: true, clear: false, mcp: false, preset: false };
const resetSwitches = () => {
  try {
    mkdirSync(dirname(USER_SETTINGS), { recursive: true });
    writeFileSync(USER_SETTINGS, `${JSON.stringify(DEFAULT_SWITCHES)}
`);
  } catch { /* read-only user dir: the run asserts what it finds */ }
};
resetSwitches();
process.on('exit', resetSwitches);

// The login action spawns a detached browser round-trip; in tests the host
// answers dry-run instead (DSH_ZHILIAN_BOX_TEST).
process.env.DSH_ZHILIAN_BOX_TEST = '1';
// The usage module talks to the site; point it at a closed port so the run
// asserts graceful degradation instead of depending on the network.
process.env.DSH_ZHILIAN_BOX_SITE = 'http://127.0.0.1:1';
// The update check reads the site's version manifest; answer it locally.
globalThis.fetch = async () => new Response(JSON.stringify({ plugins: { 'dsh-zhilian-box': { version: '1.1.1' } } }), { status: 200, headers: { 'content-type': 'application/json' } });
const plugin = await import(new URL('./index.js', import.meta.url).href);

let handler;
let command;
const installs = [];
const listeners = new Map();
const emit = (name, payload) => {
  for (const listener of listeners.get(name) ?? []) listener(payload);
};

const sessions = [
  { id: 'session-acc52b2f-0000', status: 'running' },
  { id: 'session-9d1c7c10-1111', status: 'idle' },
];

/** What the fake `sessionProjections` stateOf reports for contextBreakdown. */
let projectedSurfaceTokens = 26;

const ctx = {
  webServer: {
    register(route) {
      handler = route.handler;
      return () => {
        handler = undefined;
      };
    },
  },
  commands: {
    register(definition) {
      command = definition;
      return () => {
        command = undefined;
      };
    },
  },
  tokenMeter: {
    estimateMessage(message) {
      return message.content.reduce((sum, block) => sum + (block.text?.length ?? 0), 0);
    },
  },
  inject(_names, callback) {
    callback(ctx);
    return () => {};
  },
  effect(callback) {
    callback();
  },
  get(name) {
    if (name === 'pluginManager') {
      return {
        profile: { dir: profile },
        listBundles: async () => [{ name: 'dsh-zhilian-box', installed: true, removable: true, source: 'link:C:/x/dsh-zhilian-box' }],
        installBundle: async (spec, options) => { installs.push({ spec, options }); return { application: 'restart-required', changed: true }; }
      };
    }
    if (name === 'agents') return { list: () => sessions };
    if (name === 'sessionProjections') {
      return { stateOf: () => ({ surfaceTokens: projectedSurfaceTokens }) };
    }
    return undefined;
  },
  on(name, listener) {
    const list = listeners.get(name) ?? [];
    list.push(listener);
    listeners.set(name, list);
    return () => {};
  },
};

plugin.apply(ctx);

function call(method, path, body) {
  return new Promise((resolve) => {
    const req = {
      method,
      url: path,
      socket: { remoteAddress: '127.0.0.1' },
      on(event, callback) {
        if (event === 'data' && body !== undefined) callback(body);
        if (event === 'end') callback();
      },
    };
    const chunks = [];
    const res = {
      headersSent: false,
      status: 0,
      headers: {},
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers ?? {};
        this.headersSent = true;
      },
      end(text) {
        if (text !== undefined) chunks.push(text);
        const raw = chunks.join('');
        resolve({
          status: this.status,
          headers: this.headers,
          raw,
          body: raw === '' ? null : JSON.parse(raw),
        });
      },
    };
    handler(req, res);
  });
}

const results = [];
const check = (name, ok, detail) => {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === undefined ? '' : `  ${detail}`}`);
};


// ── toolbox module switches: turn /clear on through the real API ───────────
let switches = await call('GET', '/dsh-zhilian-box/api/settings');
check('settings readable', switches.status === 200 && switches.body.modules.clear === false,
  JSON.stringify(switches.body));
let flip = await call('POST', '/dsh-zhilian-box/api/settings/modules', '{"clear":true}');
check('clear can be enabled', flip.status === 200 && flip.body.modules.clear === true,
  JSON.stringify(flip.body));

const status = () => call('GET', '/dsh-zhilian-box/api/status');
const restart = (payload) => call('POST', '/dsh-zhilian-box/api/restart', payload);

let r = await status();
check('status answers 200', r.status === 200, JSON.stringify(r.body));
check('only the running session is counted', r.body.running === 1, `running=${String(r.body.running)}`);
check('running session is shown by short id', r.body.runningSessions[0] === 'acc52b2f');
check('no install activity at rest', r.body.install.active === false && r.body.install.queued === false);

r = await call('POST', '/dsh-zhilian-box/api/status');
check('status rejects POST (405)', r.status === 405);

r = await call('GET', '/dsh-zhilian-box/api/nope');
check('unknown route answers 404', r.status === 404);

r = await restart('{}');
check('unconfirmed restart is refused (409)', r.status === 409, r.body?.error);
check('refusal names the running session count', r.body?.running === 1);

writeFileSync(join(profile, 'package.json.lock'), '');
r = await status();
check('profile lock reads as queued', r.body.install.queued === true, JSON.stringify(r.body.install));
r = await restart('{}');
check('queued install is refused (409)', r.status === 409);
rmSync(join(profile, 'package.json.lock'));

const runRecord = join(profile, '.plugin-manager', 'run.json');
writeFileSync(runRecord, '{"pid":4242,"grouped":true}\n');
r = await status();
check('run record reads as active', r.body.install.active === true, JSON.stringify(r.body.install));
check('active install is attributed to the profile', r.body.install.source === 'profile');
r = await restart('{}');
check('active install is refused (409)', r.status === 409, r.body?.error);
const old = (Date.now() - 40 * 60 * 1000) / 1000;
utimesSync(runRecord, old, old);
r = await status();
check('stale run record stops counting', r.body.install.active === false, JSON.stringify(r.body.install));
rmSync(runRecord);

emit('plugin-manager/install-state', {
  requestId: 'req-1',
  phase: 'installing',
  attempt: { registry: 'https://registry.npmmirror.com/', index: 2, total: 2 },
});
r = await status();
check('manager install reads as active', r.body.install.active === true, JSON.stringify(r.body.install));
check('registry is surfaced', r.body.install.registry === 'https://registry.npmmirror.com/');
check('registry attempt is surfaced', r.body.install.attempt?.index === 2 && r.body.install.attempt?.total === 2);
check('manager install is attributed to the manager', r.body.install.source === 'manager');

r = await restart('{}');
check('manager install is refused (409)', r.status === 409, r.body?.error);

emit('plugin-manager/install-state', { requestId: 'req-1', phase: 'applying' });
r = await status();
check('applying a bundle is not an install', r.body.install.active === false, JSON.stringify(r.body.install));

emit('plugin-manager/install-state', { requestId: 'req-2', phase: 'cancelling' });
r = await status();
check('a cancelling install still counts', r.body.install.active === true && r.body.install.cancelling === 1);

emit('plugin-manager/changed', { reason: 'install' });
r = await status();
check(
  'a completed operation clears the picture',
  r.body.install.active === false && r.body.install.queued === false,
);

emit('plugin-manager/install-log', { stream: 'stdout', text: 'Progress' });
r = await status();
check('pnpm output reads as active', r.body.install.active === true, JSON.stringify(r.body.install));
emit('plugin-manager/install-log', { stream: 'stdout', text: '', exitCode: 0 });
r = await status();
check('pnpm exit clears it', r.body.install.active === false, JSON.stringify(r.body.install));

// --- /clear -----------------------------------------------------------------

/** Fake session: ordered surface nodes plus the events the command may read. */
function makeSession(headType, nodes) {
  const appended = [];
  return {
    appended,
    surface: { nodes },
    eventAt(seq) {
      if (seq === nodes[0] && headType === 'system/message') {
        return {
          type: headType,
          data: { message: { id: 'sys', role: 'system', content: [{ type: 'text', text: 'system' }] } },
        };
      }
      return {
        type: 'user/message',
        data: { id: `u-${seq}`, role: 'user', content: [{ type: 'text', text: '0123456789' }], source: { kind: 'user' } },
      };
    },
    append(type, data, opts) {
      appended.push({ type, data, opts });
      return { seq: 999 };
    },
  };
}

check('/clear is registered', command?.name === 'clear' && typeof command.handler === 'function');

let clearSession = makeSession('system/message', [10, 11, 12]);
let outcome = await command.handler({ agent: { status: 'idle', session: clearSession } });
let [prune, append] = clearSession.appended;
check('/clear succeeds on an idle session', outcome.kind === 'success', outcome.text);
check('a shadow price precedes the checkpoint', prune?.type === 'compaction/prune'
  && JSON.stringify(prune?.data.shadowedSeqs) === '[11,12]'
  && JSON.stringify(prune?.data.shadowedRange) === '{"start":11,"end":12}');
check('the shadow price matches the meter', prune?.data.shadowedTokenCount === 20, String(prune?.data.shadowedTokenCount));
check('system prompt node is not shadowed', append?.opts.surfaceOp.startSeq === 11);
check('every later node is shadowed', append?.opts.surfaceOp.endSeq === 12
  && JSON.stringify(append?.opts.sourceEventSeqs) === '[11,12]');
check('checkpoint is a user message', append?.type === 'user/message' && append?.data.role === 'user');
check('checkpoint carries a stable id', typeof append?.data.id === 'string' && append.data.id.length > 0);
check('checkpoint source is plain user', append?.data.source?.kind === 'user');
check('checkpoint notice is nonempty', append?.data.content?.[0]?.type === 'text'
  && append.data.content[0].text.length > 0);
check('/clear reports the cleared count', outcome.text.includes('2'), outcome.text);

clearSession = makeSession('system/message', [10]);
outcome = await command.handler({ agent: { status: 'idle', session: clearSession } });
check('/clear on system-only history is a no-op', clearSession.appended.length === 0
  && outcome.kind === 'success', outcome.text);

clearSession = makeSession('user/message', [20, 21]);
projectedSurfaceTokens = 20;
outcome = await command.handler({ agent: { status: 'idle', session: clearSession } });
append = clearSession.appended[1];
check('without a system head every node is shadowed', append?.opts.surfaceOp.startSeq === 20
  && append?.opts.surfaceOp.endSeq === 21, JSON.stringify(append?.opts));

// An earlier clear written without a shadow price leaves the projection above
// the real surface; the next clear folds that drift into its own claim.
projectedSurfaceTokens = 1000;
clearSession = makeSession('system/message', [10, 11, 12]);
outcome = await command.handler({ agent: { status: 'idle', session: clearSession } });
check('a stale projection is healed by the next claim',
  clearSession.appended[0]?.data.shadowedTokenCount === 994,
  String(clearSession.appended[0]?.data.shadowedTokenCount));

clearSession = makeSession('system/message', [10, 11]);
outcome = await command.handler({ agent: { status: 'running', session: clearSession } });
check('/clear refuses while a reply is streaming', outcome.kind === 'error'
  && clearSession.appended.length === 0, outcome.text);

// --- toolbox MCP module ----------------------------------------------------

let m = await call('GET', '/dsh-zhilian-box/api/mcp/state');
check('mcp state answers 200', m.status === 200, JSON.stringify(m.body));
check('mcp state reports the shipped bridge', m.body.bridgeInstalled === true);
const hasTokens = existsSync(join(homedir(), '.dsh', 'local-mcp', 'zhilian-mcp', 'tokens.json'));
check('mcp state mirrors the tokens file', m.body.authorized === hasTokens, `authorized=${m.body.authorized} hasTokens=${hasTokens}`);
check('mcp state reports no managed block', m.body.enabled === false && m.body.legacyBlock === false);

let lg = await call('POST', '/dsh-zhilian-box/api/mcp/login', '{}');
check('login dry-runs under the test flag', lg.status === 200 && lg.body.dryRun === true, JSON.stringify(lg.body));

let en = await call('POST', '/dsh-zhilian-box/api/mcp/enable', '{}');
check('enable writes the managed block', en.status === 200 && en.body.enabled === true, JSON.stringify(en.body));
m = await call('GET', '/dsh-zhilian-box/api/mcp/state');
check('state sees the managed block', m.body.enabled === true);
const patchText = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8');
check('the block names the bridge and a node exe', patchText.includes('mcp-zhilian') && patchText.includes('bridge.mjs') && patchText.includes('command:'));

let di = await call('POST', '/dsh-zhilian-box/api/mcp/disable', '{}');
check('disable answers 200', di.status === 200);
m = await call('GET', '/dsh-zhilian-box/api/mcp/state');
check('state sees no block after disable', m.body.enabled === false);

// The pre-toolbox hand-written row (same bundle id, no marker) must read as
// on and be cuttable by disable, or its bridge survives its own off switch.
writeFileSync(join(profile, 'cordis.patch.yml'), [
  '- insert:',
  '    - id: mcp-zhilian',
  "      name: '@deepseek-ai/dsh-mcp-client'",
  '      config:',
  '        serverName: zhilian',
  '        transport: stdio',
  "        command: 'C:/Program Files/nodejs/node.exe'",
  "        args: [ 'C:/x/bridge.mjs' ]",
  '        toolCallTimeoutMs: 300000',
  '        reconnect:',
  '          enabled: true',
  '          maxAttempts: 10',
  '',
].join('\n'));
m = await call('GET', '/dsh-zhilian-box/api/mcp/state');
check('legacy row reads as on', m.body.enabled === false && m.body.legacyBlock === true, JSON.stringify(m.body));
di = await call('POST', '/dsh-zhilian-box/api/mcp/disable', '{}');
const afterLegacy = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8');
check('disable cuts the legacy row', !afterLegacy.includes('mcp-zhilian'), afterLegacy.slice(0, 80));
// --- toolbox preset module -------------------------------------------------

let ps = await call('GET', '/dsh-zhilian-box/api/preset/state');
check('preset state answers 200 and is off', ps.status === 200 && Array.isArray(ps.body.presets) && ps.body.presets.length === 2 && ps.body.presets.every((p) => p.enabled === false), JSON.stringify(ps.body));

let pe = await call('POST', '/dsh-zhilian-box/api/preset/enable', '{}');
check('preset enable writes the managed block', pe.status === 200 && pe.body.enabled === true && pe.body.restartRequired === true);
const presetPatch = readFileSync(join(profile, 'cordis.patch.yml'), 'utf8');
check('the block carries the preset insert', presetPatch.includes('preset-zhilian-regular') && presetPatch.includes('zhilian-regular'));
ps = await call('GET', '/dsh-zhilian-box/api/preset/state');
check('state sees the preset block', ps.body.presets.some((p) => p.key === 'regular' && p.enabled === true));

pe = await call('POST', '/dsh-zhilian-box/api/preset/disable', '{}');
check('preset disable answers 200', pe.status === 200);
ps = await call('GET', '/dsh-zhilian-box/api/preset/state');
check('state sees the preset block gone', ps.body.presets.every((p) => p.enabled === false));
check('the patch no longer carries the row', !readFileSync(join(profile, 'cordis.patch.yml'), 'utf8').includes('preset-zhilian-regular'));
// --- toolbox self-update ---------------------------------------------------

let up = await call('GET', '/dsh-zhilian-box/api/update/state');
check('update state answers 200', up.status === 200, JSON.stringify(up.body));
check('no update when the manifest matches the installed version', up.body.available === false && up.body.latest === '1.1.1', JSON.stringify(up.body));
check('update state reports the installed version', /^\d+\.\d+\.\d+$/.test(String(up.body.version)), String(up.body.version));

globalThis.fetch = async () => new Response(JSON.stringify({ plugins: { 'dsh-zhilian-box': { version: '9.9.9' } } }), { status: 200, headers: { 'content-type': 'application/json' } });
up = await call('GET', '/dsh-zhilian-box/api/update/state?force=1');
check('a newer manifest version is on offer', up.body.available === true && up.body.latest === '9.9.9', JSON.stringify(up.body));

up = await call('POST', '/dsh-zhilian-box/api/update/install', '{}');
check('a copy installed from a local folder is refused with guidance', up.status === 400 && up.body.code === 'not-removable' && installs.length === 0, JSON.stringify(up.body));
check('the guidance names the manual route', /插件页/.test(String(up.body.error)), String(up.body.error));
// A removable copy (installed from the repository) is updated.
let removable = false;
ctx.get = (name) => (name === 'pluginManager'
  ? {
      profile: { dir: profile },
      listBundles: async () => [{ name: 'dsh-zhilian-box', installed: true, removable, source: 'github:wsl1602291891-stack/dsh-zhilian-box' }],
      installBundle: async (spec, options) => { installs.push({ spec, options }); return { application: 'restart-required', changed: true }; }
    }
  : undefined);
removable = true;
up = await call('POST', '/dsh-zhilian-box/api/update/install', '{}');
check('a removable copy is updated through the plugin manager', up.status === 200 && installs.length === 1 && installs[0].spec.endsWith('dsh-zhilian-box-9.9.9.tgz'), JSON.stringify(up.body));
check('install names the exact package and version', JSON.stringify(installs[0]?.options?.expected) === '{"name":"dsh-zhilian-box","version":"9.9.9"}', JSON.stringify(installs[0]?.options?.expected));

up = await call('GET', '/dsh-zhilian-box/api/update/install');
check('install rejects GET (405)', up.status === 405);

// --- toolbox recommendations ----------------------------------------------

// Seed the temp profile with a realistic dependency set so the
// recommendations feed sees the market and both plugins installed.
writeFileSync(join(profile, 'package.json'), JSON.stringify({ dependencies: { dshmarket: '1.73.23', '@kenz1117/dsh-ui-usage-billing': '1.8.9', 'dsh-client-auto-continue': '0.20.2' } }));

let rc = await call('GET', '/dsh-zhilian-box/api/recommendations');
check('recommendations answers 200', rc.status === 200, JSON.stringify(rc.body).slice(0, 120));
check('recommendations detects the market', rc.body.market === true);
check('recommendations lists all plugins', Array.isArray(rc.body.plugins) && rc.body.plugins.length === 5);
check('upstream usage is reported installed', rc.body.plugins.some((p) => p.id === '@kenz1117/dsh-ui-usage-billing' && p.installed === true));
check('auto-continue is reported installed', rc.body.plugins.some((p) => p.id === 'dsh-client-auto-continue' && p.installed === true));
rmSync(profile, { recursive: true, force: true });
const failed = results.filter((entry) => !entry.ok);
console.log(`\n${String(results.length - failed.length)}/${String(results.length)} passed`);
if (failed.length > 0) process.exitCode = 1;
