/**
 * 智连API（si.zlink.win，备用 si.888425.xyz）MCP 桥。
 *
 * 远端是「Streamable HTTP + OAuth」的 MCP 服务器，DSH 内置的 dsh-mcp-client
 * 只支持 stdio / streamable-http + 静态请求头，不会走 OAuth。于是由本进程承担：
 *   DSH ──stdio(JSON-RPC 每行一条)──> bridge ──HTTPS POST /mcp(Bearer)──> si.zlink.win
 * access_token 过期前用 refresh_token 自动续期（tokens.json 由 login.mjs 写入）。
 *
 * 无第三方依赖。日志写同目录 bridge.log，绝不打印令牌。
 *
 * 用法：
 *   node bridge.mjs                # 作为 stdio MCP 服务器运行（DSH 用这个）
 *   node bridge.mjs --list-tools   # 自检：初始化并列出工具后退出
 *   node bridge.mjs --refresh      # 只续期一次令牌
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKENS_FILE = path.join(HERE, 'tokens.json');
const LOG_FILE = path.join(HERE, 'bridge.log');
const LOG_MAX_BYTES = 1024 * 1024;

// 三网优化入口优先；旧域名作为备用，新域名解析不到时自动改走旧域名。
const MCP_ORIGINS = ['https://si.zlink.win', 'https://si.888425.xyz'];
let mcpOriginIndex = 0;
const mcpUrl = (path) => `${MCP_ORIGINS[mcpOriginIndex]}${path}`;

async function mcpFetch(path, init = {}) {
  const order = [MCP_ORIGINS[mcpOriginIndex], ...MCP_ORIGINS.filter((_, i) => i !== mcpOriginIndex)];
  let lastError;
  for (const [attempt, origin] of order.entries()) {
    try {
      const res = await fetch(`${origin}${path}`, init);
      if (res.status < 500 || attempt === order.length - 1) {
        mcpOriginIndex = MCP_ORIGINS.indexOf(origin);
        return res;
      }
      res.body?.cancel?.().catch(() => {});
      lastError = new Error(`HTTP ${res.status}`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}
const REFRESH_SKEW_MS = 120 * 1000;
const REQ_TIMEOUT_MS = 120 * 1000;
const CALL_TIMEOUT_MS = 300 * 1000;

const argv = process.argv.slice(2);

function log(msg) {
  const line = `${new Date().toISOString()} ${msg}\n`;
  try {
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      fs.renameSync(LOG_FILE, `${LOG_FILE}.1`);
    }
  } catch { /* 日志轮转失败不影响主流程 */ }
  try { fs.appendFileSync(LOG_FILE, line); } catch { /* 只读目录时静默 */ }
}

function fail(msg) {
  log(`错误：${msg}`);
  process.stderr.write(`[zhilian-mcp] ${msg}\n`);
}

// ---------------------------------------------------------------- token 管理

let tokens = null;

function loadTokens() {
  let raw;
  try { raw = fs.readFileSync(TOKENS_FILE, 'utf8'); } catch {
    throw new Error(`读不到 ${TOKENS_FILE}，先运行 node login.mjs 完成授权`);
  }
  const t = JSON.parse(raw);
  if (!t.client_id || !t.token_endpoint) throw new Error('tokens.json 缺少 client_id / token_endpoint，重新运行 login.mjs');
  return t;
}

function saveTokens(t) {
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(t, null, 2) + '\n', { mode: 0o600 });
  tokens = t;
}

let refreshInFlight = null;

async function refreshTokens(force = false) {
  if (!tokens) tokens = loadTokens();
  if (!force && tokens.access_token && tokens.expires_at && tokens.expires_at - Date.now() > REFRESH_SKEW_MS) {
    return tokens.access_token;
  }
  if (!tokens.refresh_token) {
    throw new Error('access_token 已过期且没有 refresh_token，重新运行 node login.mjs');
  }
  if (refreshInFlight) return refreshInFlight;

  refreshInFlight = (async () => {
    // 授权端点统一取当前 mcpUrl('') 的源站：旧版 tokens.json 里存的是 api 域名，
    // 服务端切到 si 之后再用旧端点续期，拿到的会是与本站 resource 不符的令牌。
    const tokenEndpoint = tokens.token_endpoint
      ? tokens.token_endpoint.replace(new URL(tokens.token_endpoint).origin, new URL(mcpUrl('')).origin)
      : mcpUrl('/mcp/token');
    const form = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token,
      client_id: tokens.client_id,
      resource: mcpUrl('/mcp'),
    });
    const res = await mcpFetch(tokenEndpoint.slice(new URL(tokenEndpoint).origin.length), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: form.toString(),
      signal: AbortSignal.timeout(30000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`refresh_token 续期失败 HTTP ${res.status}：${text.slice(0, 200)}`);
    }
    const body = JSON.parse(text);
    if (!body.access_token) throw new Error('续期响应里没有 access_token');
    saveTokens({
      ...tokens,
      access_token: body.access_token,
      refresh_token: body.refresh_token ?? tokens.refresh_token,
      expires_at: body.expires_in ? Date.now() + Number(body.expires_in) * 1000 : null,
      refreshed_at: new Date().toISOString(),
    });
    log(`令牌已续期，有效期 ${body.expires_in ? Math.round(Number(body.expires_in) / 60) + ' 分钟' : '未声明'}`);
    return tokens.access_token;
  })().finally(() => { refreshInFlight = null; });

  return refreshInFlight;
}

// ---------------------------------------------------------- 远端 JSON-RPC

let sessionId = null;
let protocolVersion = null;

function parseSseLines(chunkBuf, onMessage) {
  let idx;
  while ((idx = chunkBuf.buf.indexOf('\n')) >= 0) {
    const line = chunkBuf.buf.slice(0, idx).replace(/\r$/, '');
    chunkBuf.buf = chunkBuf.buf.slice(idx + 1);
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    let msg;
    try { msg = JSON.parse(payload); } catch { continue; }
    if (onMessage(msg)) return true;
  }
  return false;
}

async function postOnce(bodyObj, timeoutMs) {
  const token = await refreshTokens();
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
  };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  if (protocolVersion) headers['mcp-protocol-version'] = protocolVersion;

  const res = await mcpFetch('/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify(bodyObj),
    signal: AbortSignal.timeout(timeoutMs),
  });

  const newSession = res.headers.get('mcp-session-id');
  if (newSession) sessionId = newSession;

  if (res.status === 401) {
    res.body?.cancel?.().catch(() => {});
    await refreshTokens(true);
    return { retry: true };
  }
  if (res.status === 404 && sessionId) {
    res.body?.cancel?.().catch(() => {});
    sessionId = null;
    protocolVersion = null;
    return { retry: true };
  }
  if (res.status === 202 || res.status === 204) {
    res.body?.cancel?.().catch(() => {});
    return { empty: true };
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`远端 HTTP ${res.status}${text ? '：' + text.slice(0, 200) : ''}`);
  }

  const ctype = res.headers.get('content-type') ?? '';
  if (!ctype.includes('text/event-stream')) {
    const text = await res.text();
    return text ? { message: JSON.parse(text) } : { empty: true };
  }

  // SSE：读到与期望 id 匹配的那条消息就返回
  const wanted = bodyObj.id;
  const chunkBuf = { buf: '' };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let found;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      chunkBuf.buf += decoder.decode(value, { stream: true });
      parseSseLines(chunkBuf, (msg) => {
        if (wanted !== undefined && msg.id === wanted && (msg.result !== undefined || msg.error !== undefined)) {
          found = msg;
          return true;
        }
        return false;
      });
      if (found) break;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
  return found ? { message: found } : { empty: true };
}

async function rpc(method, params, timeoutMs = REQ_TIMEOUT_MS) {
  const id = ++rpc.seq;
  const bodyObj = { jsonrpc: '2.0', id, method };
  if (params !== undefined) bodyObj.params = params;
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await postOnce(bodyObj, timeoutMs);
    if (out.retry) continue;
    if (out.message) {
      if (out.message.error) {
        const e = new Error(out.message.error.message ?? '远端返回错误');
        e.rpcError = out.message.error;
        throw e;
      }
      return out.message.result;
    }
    throw new Error(`远端没有返回 ${method} 的响应`);
  }
  throw new Error(`${method} 连续失败（401/404 重试已用尽）`);
}
rpc.seq = 0;

async function notify(method, params) {
  const bodyObj = { jsonrpc: '2.0', method };
  if (params !== undefined) bodyObj.params = params;
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await postOnce(bodyObj, REQ_TIMEOUT_MS);
    if (!out.retry) return;
  }
}

let initResult = null;

/** 同一个远端会话只握手一次：DSH 客户端会再发一次 initialize，不能重复发给远端。 */
async function handshake() {
  if (initResult) return initResult;
  const result = await rpc('initialize', {
    protocolVersion: '2026-07-28',
    capabilities: {},
    clientInfo: { name: 'dsh-zhilian-bridge', version: '1.0.0' },
  });
  protocolVersion = result?.protocolVersion ?? '2026-07-28';
  await notify('notifications/initialized');
  initResult = result;
  return result;
}

// ------------------------------------------------------------- stdio 服务器

const write = (obj) => {
  process.stdout.write(JSON.stringify(obj) + '\n');
};

function ok(id, result) { write({ jsonrpc: '2.0', id, result }); }
function err(id, code, message, data) {
  write({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } });
}

async function main() {
  if (argv.includes('--list-tools')) {
    const init = await handshake();
    const list = await rpc('tools/list', {});
    process.stdout.write(JSON.stringify({
      serverInfo: init?.serverInfo,
      protocolVersion: protocolVersion,
      instructions: init?.instructions ? init.instructions.slice(0, 500) : null,
      tools: (list?.tools ?? []).map((t) => ({ name: t.name, description: t.description ?? '' })),
    }, null, 2) + '\n');
    return;
  }

  if (argv.includes('--refresh')) {
    await refreshTokens(true);
    process.stdout.write(JSON.stringify({ ok: true, expires_at: tokens?.expires_at ?? null }) + '\n');
    return;
  }

  // 预检：token 可用就先握手，失败也让进程活着，由调用时的错误暴露原因
  try {
    await handshake();
    log('已连上远端 MCP 服务器');
  } catch (e) {
    fail(`启动握手失败：${e.message}`);
  }

  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let msg;
    try { msg = JSON.parse(trimmed); } catch { err(null, -32700, '请求不是合法 JSON'); continue; }

    const { id, method, params } = msg;
    const isNotification = id === undefined || id === null;

    if (method === 'initialize') {
      try {
        const result = await handshake();
        ok(id, result);
      } catch (e) {
        err(id, -32603, `initialize 失败：${e.message}`);
      }
      continue;
    }
    if (method === 'notifications/initialized') {
      continue; // 桥在 handshake 里已经发给远端
    }
    if (isNotification) {
      try { await notify(method, params); } catch (e) { log(`通知 ${method} 转发失败：${e.message}`); }
      continue;
    }
    if (method === 'ping') { ok(id, {}); continue; }

    try {
      const timeout = method === 'tools/call' ? CALL_TIMEOUT_MS : REQ_TIMEOUT_MS;
      const result = await rpc(method, params, timeout);
      ok(id, result ?? {});
    } catch (e) {
      err(id, e.rpcError?.code ?? -32603, e.rpcError?.message ?? e.message, e.rpcError?.data);
      log(`${method} 失败：${e.message}`);
    }
  }
  log('stdin 关闭，桥退出');
}

main().catch((e) => {
  fail(`致命错误：${e.message}`);
  process.exit(1);
});
