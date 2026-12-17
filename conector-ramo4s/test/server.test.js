// Servidor HTTP: token, API REST e MCP remoto, contra o SAP falso.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-sap.js';

let mock, srv, base;
before(async () => {
  mock = await startMock();
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r4s-')), 'config.json');
  fs.writeFileSync(f, JSON.stringify({ b1: { DEMO: { url: `${mock.base}/b1s/v1`, companyDb: 'SBO', user: 'manager', passwordEnv: 'S_B1_PW' } }, s4: {} }));
  Object.assign(process.env, { CONNECTOR_CONFIG: f, S_B1_PW: 'b1pw', CONNECTOR_TOKEN: 'segredo-de-teste', HOST: '127.0.0.1', SERVER_TOOLS: 'listar_perfis,b1_testar_conexao,b1_extrair,s4_testar_conexao,s4_ler_tabela,s4_enviar_registros' });
  const { app } = await import('../src/server.js');
  await new Promise((r) => { srv = app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${srv.address().port}`;
});
after(() => { srv.close(); mock.server.close(); });

const auth = { Authorization: 'Bearer segredo-de-teste', 'Content-Type': 'application/json' };

test('tela e health são públicos; API exige token', async () => {
  assert.equal((await fetch(base + '/')).status, 200);
  assert.equal((await fetch(base + '/health')).status, 200);
  const r = await fetch(base + '/api/listar_perfis', { method: 'POST', body: '{}' });
  assert.equal(r.status, 401);
});

test('REST: extração por perfil', async () => {
  const r = await fetch(base + '/api/b1_extrair', { method: 'POST', headers: auth, body: JSON.stringify({ profile: 'DEMO', entity: 'Items' }) });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).count, 7);
});

test('REST: credenciais na chamada ficam desligadas no modo servidor', async () => {
  const r = await fetch(base + '/api/b1_testar_conexao', { method: 'POST', headers: auth, body: JSON.stringify({ url: `${mock.base}/b1s/v1`, companyDb: 'X', user: 'u', password: 'b1pw' }) });
  assert.equal(r.status, 422);
  assert.match((await r.json()).error, /só aceita perfis/);
});

test('REST: operação fora de SERVER_TOOLS dá 404', async () => {
  const r = await fetch(base + '/api/nao_existe', { method: 'POST', headers: auth, body: '{}' });
  assert.equal(r.status, 404);
});

test('REST: campo desconhecido é recusado', async () => {
  const r = await fetch(base + '/api/b1_extrair', { method: 'POST', headers: auth, body: JSON.stringify({ profile: 'DEMO', entity: 'Items', foo: 1 }) });
  assert.equal(r.status, 422);
});

test('MCP remoto: lista ferramentas e chama b1_extrair', async () => {
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  const client = new Client({ name: 'teste', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(base + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer segredo-de-teste' } } }));
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['b1_extrair', 'b1_testar_conexao', 'listar_perfis', 's4_enviar_registros', 's4_ler_tabela', 's4_testar_conexao']);
  const res = await client.callTool({ name: 'b1_extrair', arguments: { profile: 'DEMO', entity: 'Items' } });
  assert.equal(JSON.parse(res.content[0].text).count, 7);
  const bad = await client.callTool({ name: 'b1_extrair', arguments: { profile: 'NAO_EXISTE', entity: 'Items' } });
  assert.equal(bad.isError, true);
  await client.close();
});
