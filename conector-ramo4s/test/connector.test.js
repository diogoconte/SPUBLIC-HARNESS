import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startMock } from './mock-sap.js';

let mock, cfgFile;
before(async () => {
  mock = await startMock();
  cfgFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'r4c-')), 'config.json');
  fs.writeFileSync(cfgFile, JSON.stringify({
    b1: { DEMO: { url: `${mock.base}/b1s/v1`, companyDb: 'SBO_DEMO', user: 'manager', passwordEnv: 'T_B1_PW' }, ENVS: { url: `${mock.base}/b1s/v1`, companyDbEnv: 'T_B1_DB', userEnv: 'T_B1_USER', passwordEnv: 'T_B1_PW' } },
    s4: {
      PROD: { tenant: mock.base, servicePath: '/sap/opu/odata/sap/API_PRODUCT_SRV', user: 'COMM', passwordEnv: 'T_S4_PW' },
      AUX: { tenant: mock.base, servicePath: '/sap/opu/odata/sap/ZAUX', user: 'COMM', passwordEnv: 'T_S4_PW' },
    },
  }));
  process.env.CONNECTOR_CONFIG = cfgFile;
  process.env.T_B1_PW = 'b1pw';
  process.env.T_B1_DB = 'SBO_X';
  process.env.T_B1_USER = 'manager';
  process.env.T_S4_PW = 'pw';
});
after(() => mock.server.close());

const ops = () => import('../src/operations.js');

test('B1: teste de conexão faz login e logout', async () => {
  const { runOperation } = await ops();
  const r = await runOperation('b1_testar_conexao', { profile: 'DEMO' });
  assert.equal(r.ok, true);
  assert.equal(r.version, '1000190');
  assert.equal(mock.state.sessions.size, 0, 'sessão encerrada');
});

test('B1: senha errada traz a mensagem do Service Layer', async () => {
  const { runOperation } = await ops();
  await assert.rejects(runOperation('b1_testar_conexao', { url: `${mock.base}/b1s/v1`, companyDb: 'X', user: 'u', password: 'errada' }), /Fail to get DB Credentials/);
});

test('B1: extração segue a paginação e devolve { value }', async () => {
  const { runOperation } = await ops();
  const { extract } = await import('../src/b1.js');
  const { resolveB1 } = await import('../src/config.js');
  const r = await extract(resolveB1({ profile: 'DEMO' }), { entity: 'Items', pageSize: 3 });
  assert.equal(r.count, 7);
  assert.equal(r.pages, 3);
  assert.deepEqual(r.value.map((x) => x.ItemCode), ['A0', 'A1', 'A2', 'A3', 'A4', 'A5', 'A6']);
  assert.match(decodeURIComponent(mock.state.lastItemsQuery), /ItemCode,ItemName/);
  const r2 = await runOperation('b1_extrair', { profile: 'DEMO', entity: 'Items', maxRecords: 5 });
  assert.equal(r2.count, 5);
  assert.equal(r2.truncated, false); // página padrão 500 traz tudo de uma vez
});

test('B1: entidade inválida é recusada', async () => {
  const { runOperation } = await ops();
  await assert.rejects(runOperation('b1_extrair', { profile: 'DEMO', entity: '../Login' }), /Entidade inválida/);
});

test('S/4: teste de serviço lista entity sets', async () => {
  const { runOperation } = await ops();
  const r = await runOperation('s4_testar_conexao', { profile: 'PROD' });
  assert.equal(r.odataVersion, 'V2');
  assert.deepEqual(r.entitySets, ['A_Product', 'A_ProductPlant']);
});

test('S/4: senha errada explica o 401', async () => {
  const { runOperation } = await ops();
  await assert.rejects(runOperation('s4_testar_conexao', { tenant: mock.base, servicePath: '/sap/opu/odata/sap/API_PRODUCT_SRV', user: 'COMM', password: 'x' }), /usuário ou senha de comunicação incorretos/);
});

test('S/4: leitura de CDS segue __next e limpa __metadata', async () => {
  const { runOperation } = await ops();
  const r = await runOperation('s4_ler_tabela', { profile: 'AUX', entitySet: 'I_Plant' });
  assert.equal(r.count, 3);
  assert.equal(r.pages, 2);
  assert.deepEqual(r.rows[0], { Plant: '1010', PlantName: 'Fábrica' });
});

test('S/4: envio com CSRF, renovação do token e erro por registro', async () => {
  const { runOperation } = await ops();
  mock.state.expireNextToken = true;
  const r = await runOperation('s4_enviar_registros', {
    profile: 'PROD', entitySet: 'A_Product',
    records: [{ Product: 'P1', ProductType: 'FERT' }, { ProductType: 'FERT' }, { Product: 'P3' }],
  });
  assert.equal(r.created, 2);
  assert.equal(r.failed, 1);
  assert.equal(r.results[0].status, 'criado');
  assert.match(r.results[1].message, /Product number missing/);
  assert.deepEqual(mock.state.posts.map((p) => p.Product), ['P1', 'P3']);
});

test('S/4: simulação não grava', async () => {
  const { runOperation } = await ops();
  const before = mock.state.posts.length;
  const r = await runOperation('s4_enviar_registros', { profile: 'PROD', entitySet: 'A_Product', records: [{ Product: 'P9' }], simulate: true });
  assert.equal(r.simulated, true);
  assert.equal(mock.state.posts.length, before);
});

test('Config: allowedHosts bloqueia host fora da lista', async () => {
  const cfg = await import('../src/config.js');
  cfg.resetConfig();
  process.env.ALLOWED_HOSTS = '*.s4hana.cloud.sap';
  const { runOperation } = await ops();
  await assert.rejects(runOperation('s4_testar_conexao', { profile: 'PROD' }), /não está na lista allowedHosts/);
  delete process.env.ALLOWED_HOSTS;
  cfg.resetConfig();
});

test('Config: listar perfis não expõe senha', async () => {
  const { runOperation } = await ops();
  const r = await runOperation('listar_perfis', {});
  assert.equal(r.b1[0].name, 'DEMO');
  assert.ok(!JSON.stringify(r).includes('b1pw'));
});

test('B1: perfil com base e usuário em variáveis de ambiente', async () => {
  const { runOperation } = await ops();
  const r = await runOperation('b1_testar_conexao', { profile: 'ENVS' });
  assert.equal(r.ok, true);
  const p = await runOperation('listar_perfis', {});
  assert.deepEqual(p.b1.find((x) => x.name === 'ENVS'), { name: 'ENVS', url: `${mock.base}/b1s/v1`, companyDb: 'SBO_X', user: 'manager' });
});

test('B1: gateway sem Set-Cookie usa o SessionId do corpo', async () => {
  const { runOperation } = await ops();
  mock.state.noCookies = true;
  try {
    const r = await runOperation('b1_extrair', { profile: 'DEMO', entity: 'Items' });
    assert.equal(r.count, 7);
  } finally { mock.state.noCookies = false; }
});
