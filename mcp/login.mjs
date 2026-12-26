/**
 * 智连API（si.zlink.win，备用 si.888425.xyz）MCP 的一次性 OAuth 授权。
 *
 * 流程：动态注册客户端（/mcp/register）→ PKCE(S256) → 打开浏览器授权页
 * → 本机 127.0.0.1 回环端口收 code → 换 access/refresh token → 写 tokens.json。
 *
 * 无第三方依赖。token 只写本机同目录 tokens.json，不打印到标准输出。
 *
 * 用法：node login.mjs [--port 39217] [--no-open]
 */
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOKENS_FILE = path.join(HERE, 'tokens.json');

// 三网优化入口优先；连不上时改用旧域名。
const BASES = ['https://si.zlink.win', 'https://si.888425.xyz'];
let BASE = BASES[0];
const SCOPE = 'mcp';
const resourceUrl = () => `${BASE}/mcp`;
const asMetadataUrl = () => `${BASE}/.well-known/oauth-authorization-server`;

const argv = process.argv.slice(2);
const portArg = argv.indexOf('--port');
const PORT = portArg >= 0 ? Number(argv[portArg + 1]) : 39217;
const NO_OPEN = argv.includes('--no-open');
const REDIRECT_URI = `http://127.0.0.1:${PORT}/callback`;
const TIMEOUT_MS = 10 * 60 * 1000;

const log = (msg) => process.stderr.write(`[login] ${msg}\n`);
const b64url = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function jsonFetch(url, init) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30000) });
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : undefined; } catch { body = undefined; }
  return { res, body, text };
}

async function main() {
  // 1. 授权服务器元数据（新域名连不上时改用旧域名重试一次）
  let meta;
  for (const [attempt, base] of BASES.entries()) {
    BASE = base;
    try {
      meta = await jsonFetch(asMetadataUrl(), { headers: { accept: 'application/json' } });
    } catch (error) {
      if (attempt === BASES.length - 1) throw error;
      continue;
    }
    if (meta.res.ok && meta.body?.authorization_endpoint) break;
    if (attempt === BASES.length - 1) {
      throw new Error(`读取授权服务器元数据失败：HTTP ${meta.res.status} ${meta.text.slice(0, 200)}`);
    }
  }
  const authorizationEndpoint = meta.body.authorization_endpoint;
  const tokenEndpoint = meta.body.token_endpoint;
  const registrationEndpoint = meta.body.registration_endpoint;

  // 2. 动态注册客户端（公开客户端，无 secret）
  const reg = await jsonFetch(registrationEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      client_name: 'DSH MCP bridge',
      redirect_uris: [REDIRECT_URI],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      scope: SCOPE,
    }),
  });
  if (reg.res.status !== 201 && reg.res.status !== 200) {
    throw new Error(`动态注册失败：HTTP ${reg.res.status} ${reg.text.slice(0, 200)}`);
  }
  const clientId = reg.body?.client_id;
  if (!clientId) throw new Error('动态注册响应里没有 client_id');

  // 3. PKCE + state
  const verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const state = b64url(crypto.randomBytes(16));

  const authUrl = new URL(authorizationEndpoint);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('client_id', clientId);
  authUrl.searchParams.set('redirect_uri', REDIRECT_URI);
  authUrl.searchParams.set('scope', SCOPE);
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', challenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('resource', resourceUrl());

  // 4. 回环监听，等回调
  const codePromise = new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      let url;
      try { url = new URL(req.url, `http://127.0.0.1:${PORT}`); } catch { res.writeHead(400).end('bad request'); return; }
      if (url.pathname !== '/callback') { res.writeHead(404).end('not found'); return; }
      const gotState = url.searchParams.get('state');
      const code = url.searchParams.get('code');
      const err = url.searchParams.get('error');
      const desc = url.searchParams.get('error_description');
      const page = (title, detail) =>
        `<!doctype html><meta charset="utf-8"><title>${title}</title>` +
        `<style>body{font:15px/1.7 system-ui,"Microsoft YaHei";margin:12vh auto;max-width:34em;padding:0 1.5em;color:#111}` +
        `h1{font-size:19px}b{word-break:break-all}</style><h1>${title}</h1><p>${detail}</p>`;
      if (err) {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
          .end(page('授权未完成', `站点返回 <b>${err}</b>${desc ? `：${desc}` : ''}。可以关掉本页，回到 DSH 重试。`));
        finish(reject, new Error(`授权被拒绝：${err}${desc ? ` (${desc})` : ''}`));
        return;
      }
      if (gotState !== state) {
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' })
          .end(page('state 不匹配', '这次回调不是本机发起的那次授权，已忽略。'));
        return; // 不结束等待：真实回调可能还在后面
      }
      if (!code) {
        res.writeHead(400, { 'content-type': 'text/html; charset=utf-8' }).end(page('缺少 code', '回调里没有授权码。'));
        finish(reject, new Error('回调缺少 code'));
        return;
      }
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        .end(page('授权完成', '已拿到授权码，正在换取令牌……这个窗口可以关掉了。'));
      finish(resolve, code);
    });
    server.on('error', (e) => finish(reject, e));
    server.listen(PORT, '127.0.0.1', () => log(`等待回调：${REDIRECT_URI}`));

    const timer = setTimeout(() => finish(reject, new Error('等待授权超时（10 分钟）')), TIMEOUT_MS);
    let settled = false;
    function finish(fn, value) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close(() => {});
      fn(value);
    }
  });

  // 5. 打开浏览器
  log('授权地址：' + authUrl.toString());
  if (!NO_OPEN) {
    const child = spawn('rundll32', ['url.dll,FileProtocolHandler', authUrl.toString()], { detached: true, stdio: 'ignore' });
    child.unref();
  }

  const code = await codePromise;

  // 6. 换令牌
  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    redirect_uri: REDIRECT_URI,
    client_id: clientId,
    code_verifier: verifier,
    resource: resourceUrl(),
  });
  const tok = await jsonFetch(tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: form.toString(),
  });
  if (!tok.res.ok || !tok.body?.access_token) {
    throw new Error(`换取令牌失败：HTTP ${tok.res.status} ${tok.text.slice(0, 300)}`);
  }

  const now = Date.now();
  const record = {
    saved_at: new Date(now).toISOString(),
    client_id: clientId,
    redirect_uri: REDIRECT_URI,
    token_endpoint: tokenEndpoint,
    revocation_endpoint: meta.body.revocation_endpoint,
    resource: resourceUrl(),
    scope: tok.body.scope ?? SCOPE,
    token_type: tok.body.token_type ?? 'Bearer',
    access_token: tok.body.access_token,
    refresh_token: tok.body.refresh_token,
    expires_at: tok.body.expires_in ? now + Number(tok.body.expires_in) * 1000 : null,
  };
  fs.writeFileSync(TOKENS_FILE, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });

  log(`令牌已保存：${TOKENS_FILE}`);
  log(`access_token 有效期：${tok.body.expires_in ? Math.round(Number(tok.body.expires_in) / 60) + ' 分钟' : '未声明'}` +
      `；refresh_token：${record.refresh_token ? '有' : '无'}`);
  process.stdout.write(JSON.stringify({ ok: true, expires_in: tok.body.expires_in ?? null, scope: record.scope, refresh: Boolean(record.refresh_token) }) + '\n');
}

main().catch((e) => {
  process.stderr.write(`[login] 失败：${e?.message ?? e}\n`);
  process.exit(1);
});
