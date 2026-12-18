// Fluxo OAuth completo como o claude.ai faz: descoberta, DCR, PKCE, login, token,
// chamada MCP, rotação de refresh token.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-sap.js';
import { hashPassword } from '../src/oauth.js';

let mock, srv, base;
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const freePort = () => new Promise((r) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });

before(async () => {
  mock = await startMock();
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r4o-')), 'config.json');
  fs.writeFileSync(f, JSON.stringify({
    users: [{ login: 'djo', name: 'Djo', passwordHash: hashPassword('senha-forte-123') }, { login: 'ex', passwordHash: hashPassword('outra-senha-123'), disabled: true }, { login: 'ana', passwordEnv: 'O_USER_ANA' }, { login: 'semsenha', passwordEnv: 'O_NAO_DEFINIDA' }],
    s4: { PRODUTOS: { tenant: mock.base, servicePath: '/sap/opu/odata/sap/API_PRODUCT_SRV', userEnv: 'O_S4_USER', passwordEnv: 'O_S4_PW' } },
  }));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  Object.assign(process.env, { CONNECTOR_CONFIG: f, O_S4_PW: 'pw', O_S4_USER: 'COMM', O_USER_ANA: 'senha-da-ana-123', HOST: '127.0.0.1', PORT: String(port), PUBLIC_URL: base, OAUTH_SECRET: 'x'.repeat(40) });
  delete process.env.CONNECTOR_TOKEN;
  const { app } = await import('../src/server.js');
  await new Promise((r) => { srv = app.listen(port, '127.0.0.1', r); });
});
after(() => { srv.close(); mock.server.close(); });

const form = (o) => new URLSearchParams(o).toString();
const rpc = (token, method, params = {}) => fetch(base + '/mcp', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
});

let tokens, clientId;

test('MCP sem token responde 401 com resource_metadata', async () => {
  const r = await rpc(null, 'tools/list');
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata="http:\/\/127\.0\.0\.1:\d+\/\.well-known\/oauth-protected-resource\/mcp"/);
});

test('descoberta: metadados do recurso e do servidor de autorização', async () => {
  const pr = await (await fetch(base + '/.well-known/oauth-protected-resource/mcp')).json();
  assert.equal(pr.resource, base + '/mcp');
  assert.equal(pr.authorization_servers[0], base + '/');
  const as = await (await fetch(base + '/.well-known/oauth-authorization-server')).json();
  assert.deepEqual(as.code_challenge_methods_supported, ['S256']);
  assert.ok(as.registration_endpoint);
});

test('fluxo completo: DCR, login, token, chamada MCP e refresh', async () => {
  const reg = await fetch(base + '/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }) });
  assert.equal(reg.status, 201);
  clientId = (await reg.json()).client_id;

  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const auth = await fetch(`${base}/authorize?${form({ response_type: 'code', client_id: clientId, redirect_uri: CALLBACK, code_challenge: challenge, code_challenge_method: 'S256', state: 'st1', scope: 's4', resource: base + '/mcp' })}`, { redirect: 'manual' });
  assert.equal(auth.status, 200);
  assert.match(auth.headers.get('content-security-policy'), /form-action 'self' https:\/\/claude\.ai;/, 'CSP precisa liberar o redirect para o claude.ai');
  const html = await auth.text();
  assert.match(html, /claude\.ai/);
  const reqTok = html.match(/name="req" value="([^"]+)"/)[1];

  const bad = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ req: reqTok, login: 'djo', password: 'errada' }), redirect: 'manual' });
  assert.equal(bad.status, 401);
  const off = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ req: reqTok, login: 'ex', password: 'outra-senha-123' }), redirect: 'manual' });
  assert.equal(off.status, 401, 'usuário desativado não entra');

  const ok = await fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ req: reqTok, login: 'DJO', password: 'senha-forte-123' }), redirect: 'manual' });
  assert.equal(ok.status, 302);
  const loc = new URL(ok.headers.get('location'));
  assert.equal(loc.origin + loc.pathname, CALLBACK);
  assert.equal(loc.searchParams.get('state'), 'st1');
  const code = loc.searchParams.get('code');

  const wrongPkce = await fetch(base + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'authorization_code', code, code_verifier: 'x'.repeat(43), client_id: clientId, redirect_uri: CALLBACK }) });
  assert.equal(wrongPkce.status, 400);

  const tok = await fetch(base + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: CALLBACK, resource: base + '/mcp' }) });
  assert.equal(tok.status, 200);
  tokens = await tok.json();
  assert.ok(tokens.access_token && tokens.refresh_token);

  const again = await fetch(base + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: clientId, redirect_uri: CALLBACK }) });
  assert.equal(again.status, 400, 'código é de uso único');

  const list = await (await rpc(tokens.access_token, 'tools/list')).json();
  assert.deepEqual(list.result.tools.map((t) => t.name).sort(), ['listar_perfis', 's4_enviar_registros', 's4_ler_tabela', 's4_testar_conexao']);
  const call = await (await rpc(tokens.access_token, 'tools/call', { name: 's4_testar_conexao', arguments: { profile: 'PRODUTOS' } })).json();
  assert.deepEqual(JSON.parse(call.result.content[0].text).entitySets, ['A_Product', 'A_ProductPlant']);
  const inline = await (await rpc(tokens.access_token, 'tools/call', { name: 's4_testar_conexao', arguments: { tenant: mock.base, servicePath: '/x', user: 'a', password: 'b' } })).json();
  assert.equal(inline.result.isError, true, 'credenciais na chamada ficam desligadas no servidor');

  const ref = await fetch(base + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }) });
  assert.equal(ref.status, 200);
  const t2 = await ref.json();
  assert.notEqual(t2.refresh_token, tokens.refresh_token);
  const reuse = await fetch(base + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: clientId }) });
  assert.equal(reuse.status, 400);
  assert.equal((await reuse.json()).error, 'invalid_grant');
});

test('token adulterado é recusado', async () => {
  const [p, s] = tokens.access_token.split('.');
  const forged = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), sub: 'outro' })).toString('base64url') + '.' + s;
  assert.equal((await rpc(forged, 'tools/list')).status, 401);
});

test('client_id adulterado não autoriza', async () => {
  const r = await fetch(`${base}/authorize?${form({ response_type: 'code', client_id: clientId + 'x', redirect_uri: CALLBACK, code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`, { redirect: 'manual' });
  assert.notEqual(r.status, 200);
});

test('senha do consultor por variável de ambiente (cf set-env)', async () => {
  const reg = await (await fetch(base + '/register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ redirect_uris: [CALLBACK], token_endpoint_auth_method: 'none' }) })).json();
  const page = await (await fetch(`${base}/authorize?${form({ response_type: 'code', client_id: reg.client_id, redirect_uri: CALLBACK, code_challenge: 'a'.repeat(43), code_challenge_method: 'S256' })}`)).text();
  const reqTok = page.match(/name="req" value="([^"]+)"/)[1];
  const login = (l, pw) => fetch(base + '/login', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form({ req: reqTok, login: l, password: pw }), redirect: 'manual' });
  assert.equal((await login('ana', 'senha-da-ana-123')).status, 302);
  assert.equal((await login('ana', 'errada')).status, 401);
  assert.equal((await login('semsenha', '')).status, 401, 'variável não definida não libera login');
});
