// SAP S/4HANA Cloud Public Edition: teste de serviço, leitura de tabelas
// auxiliares (CDS expostas via OData) e envio de registros com token CSRF.
import { request, cookieHeader, odataError } from './http.js';

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function auth(conn) {
  if (!conn.user || !conn.password) throw new Error('Falta usuário ou senha de comunicação do S/4HANA.');
  return 'Basic ' + Buffer.from(`${conn.user}:${conn.password}`).toString('base64');
}

export function serviceUrl(conn, servicePath) {
  if (!conn.tenant) throw new Error('Informe a URL do tenant (ex.: https://my000000-api.s4hana.cloud.sap).');
  if (!servicePath || !servicePath.startsWith('/')) throw new Error('Informe o caminho do serviço, começando com / (ex.: /sap/opu/odata/sap/API_PRODUCT_SRV).');
  return conn.tenant.replace(/\/+$/, '') + servicePath.replace(/\/+$/, '');
}

function explain(res, what) {
  const hint = {
    401: 'usuário ou senha de comunicação incorretos',
    403: 'usuário sem autorização: confira o Communication Arrangement deste serviço',
    404: 'serviço não encontrado: confira o caminho e se o serviço está no Communication Arrangement',
  }[res.status];
  return `${what}: ${odataError(res)}${hint ? ` (${hint})` : ''}`;
}

/** Testa um serviço OData lendo o documento de serviço. Lista os entity sets. */
export async function testConnection(conn, servicePath) {
  const url = serviceUrl(conn, servicePath);
  const t0 = Date.now();
  const res = await request(`${url}/?$format=json`, { headers: { Authorization: auth(conn) }, tls: conn.tls });
  if (res.status !== 200) throw new Error(explain(res, 'Teste do serviço falhou'));
  // V2: { d: { EntitySets: [...] } }  ·  V4: { value: [{ name, url }] }
  const sets = res.json?.d?.EntitySets ?? (res.json?.value || []).map((x) => x.name);
  return { ok: true, odataVersion: res.json?.d ? 'V2' : 'V4', entitySets: sets, ms: Date.now() - t0 };
}

/** Lê um entity set (ex.: uma CDS de valores como I_Plant), seguindo a paginação do servidor. */
export async function readEntity(conn, servicePath, entitySet, { select, filter, top = 5000 } = {}) {
  if (!NAME_RE.test(entitySet || '')) throw new Error('Nome do entity set inválido.');
  const url = serviceUrl(conn, servicePath);
  const qs = [
    select && `$select=${encodeURIComponent(select)}`,
    filter && `$filter=${encodeURIComponent(filter)}`,
    `$top=${Number(top) || 5000}`,
    '$format=json',
  ].filter(Boolean).join('&');
  let next = `${url}/${entitySet}?${qs}`;
  const rows = [];
  let pages = 0;
  while (next && rows.length < top) {
    const res = await request(next, { headers: { Authorization: auth(conn) }, tls: conn.tls });
    if (res.status !== 200) throw new Error(explain(res, `Leitura de ${entitySet} falhou`));
    rows.push(...(res.json?.d?.results ?? res.json?.value ?? []));
    pages++;
    const link = res.json?.d?.__next ?? res.json?.['@odata.nextLink'];
    next = link ? new URL(link, url + '/').href : null;
  }
  // Remove metadados OData V2 para devolver só os campos.
  const clean = rows.slice(0, top).map(({ __metadata, ...r }) => r);
  return { entitySet, count: clean.length, pages, rows: clean };
}

async function fetchCsrf(conn, url) {
  const res = await request(`${url}/`, {
    headers: { Authorization: auth(conn), 'x-csrf-token': 'Fetch' },
    tls: conn.tls,
  });
  const token = res.headers['x-csrf-token'];
  if (res.status !== 200 || !token) throw new Error(explain(res, 'Não foi possível obter o token CSRF'));
  return { token, cookie: cookieHeader(res.setCookies) };
}

const KEY_FIELDS = ['Product', 'BusinessPartner'];
function keyOf(obj) {
  for (const k of KEY_FIELDS) if (obj?.[k]) return obj[k];
  return null;
}

/**
 * Envia registros um a um (deep insert OData V2) com token CSRF.
 * simulate=true só valida a conexão e o token, sem gravar nada.
 */
export async function postRecords(conn, servicePath, entitySet, records, { simulate = false, stopOnError = false } = {}) {
  if (!NAME_RE.test(entitySet || '')) throw new Error('Nome do entity set inválido.');
  if (!Array.isArray(records) || !records.length) throw new Error('Nenhum registro para enviar.');
  const url = serviceUrl(conn, servicePath);
  let csrf = await fetchCsrf(conn, url);
  if (simulate) {
    return { simulated: true, total: records.length, created: 0, failed: 0, results: records.map((r, i) => ({ index: i, sourceKey: keyOf(r), status: 'simulado' })) };
  }
  const results = [];
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const send = () => request(`${url}/${entitySet}`, {
      method: 'POST',
      headers: { Authorization: auth(conn), 'x-csrf-token': csrf.token, Cookie: csrf.cookie },
      body: rec,
      tls: conn.tls,
      timeoutMs: 120000,
    });
    let res;
    try {
      res = await send();
      if (res.status === 403 && String(res.headers['x-csrf-token']).toLowerCase() === 'required') {
        csrf = await fetchCsrf(conn, url); // token expirou no meio do lote
        res = await send();
      }
    } catch (e) {
      results.push({ index: i, sourceKey: keyOf(rec), status: 'erro', message: e.message });
      if (stopOnError) break;
      continue;
    }
    if (res.status === 201 || res.status === 200) {
      const d = res.json?.d ?? res.json;
      results.push({ index: i, sourceKey: keyOf(rec), status: 'criado', key: keyOf(d) });
    } else {
      results.push({ index: i, sourceKey: keyOf(rec), status: 'erro', message: odataError(res) });
      if (stopOnError) break;
    }
  }
  const created = results.filter((r) => r.status === 'criado').length;
  return { simulated: false, total: records.length, created, failed: results.length - created, results };
}
