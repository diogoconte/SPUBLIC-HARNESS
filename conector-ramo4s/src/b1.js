// SAP Business One Service Layer: login, teste e extração paginada.
import { request, cookieHeader, odataError } from './http.js';

// Mesmas consultas que o artefato mostra na tela de Extração, para que o JSON
// devolvido aqui seja importado lá sem ajustes.
export const DEFAULT_QUERIES = {
  Items: {
    select: 'ItemCode,ItemName,ItemsGroupCode,MaterialType,InventoryUOM,BarCode,NCMCode,SalesUnitWeight,AvgStdPrice,ProductSource,Valid',
  },
  BusinessPartners: {
    select: 'CardCode,CardName,CardForeignName,CardType,GroupCode,FederalTaxID,Phone1,EmailAddress,PayTermsGrpCode,Currency,BPAddresses,BPFiscalTaxIDCollection',
    filter: "CardType ne 'cLid'",
  },
};

const ENTITY_RE = /^[A-Za-z][A-Za-z0-9_]*$/;

function base(url) {
  if (!url) throw new Error('Informe a URL do Service Layer (ex.: https://servidor:50000/b1s/v1).');
  return url.replace(/\/+$/, '');
}

export async function login(conn) {
  const { url, companyDb, user, password, tls } = conn;
  for (const [k, v] of Object.entries({ companyDb, user, password })) if (!v) throw new Error(`Falta ${k} da conexão B1.`);
  const res = await request(`${base(url)}/Login`, {
    method: 'POST',
    body: { CompanyDB: companyDb, UserName: user, Password: password },
    tls,
  });
  if (res.status !== 200) throw new Error(`Login no Service Layer falhou: ${odataError(res)}${res.headers.server ? ` [servidor: ${res.headers.server}]` : ''}`);
  // Alguns gateways na frente do Service Layer não repassam o Set-Cookie: nesse caso
  // montamos o cookie B1SESSION a partir do SessionId devolvido no corpo.
  let cookie = cookieHeader(res.setCookies);
  if (!/(^|;\s*)B1SESSION=/.test(cookie) && res.json?.SessionId) cookie = [cookie, `B1SESSION=${res.json.SessionId}`].filter(Boolean).join('; ');
  return {
    cookieNames: res.setCookies.map((c) => c.split('=')[0]),
    cookie,
    sessionId: res.json?.SessionId,
    version: res.json?.Version,
    timeoutMin: res.json?.SessionTimeout,
  };
}

export async function logout(conn, session) {
  try {
    await request(`${base(conn.url)}/Logout`, { method: 'POST', headers: { Cookie: session.cookie }, tls: conn.tls, timeoutMs: 15000 });
  } catch { /* sessão expira sozinha */ }
}

export async function testConnection(conn) {
  const t0 = Date.now();
  const s = await login(conn);
  await logout(conn, s);
  return { ok: true, version: s.version ?? null, sessionTimeoutMin: s.timeoutMin ?? null, ms: Date.now() - t0 };
}

/**
 * Extrai todos os registros de uma entidade, seguindo odata.nextLink.
 * Devolve { value:[...] } no mesmo formato do Service Layer, que o artefato importa.
 */
export async function extract(conn, { entity, select, filter, pageSize = 500, maxRecords = 50000 } = {}) {
  if (!ENTITY_RE.test(entity || '')) throw new Error('Entidade inválida. Use, por exemplo, Items ou BusinessPartners.');
  const d = DEFAULT_QUERIES[entity] || {};
  const sel = select ?? d.select;
  const fil = filter ?? d.filter;
  const qs = [sel && `$select=${encodeURIComponent(sel)}`, fil && `$filter=${encodeURIComponent(fil)}`].filter(Boolean).join('&');
  const root = base(conn.url) + '/';
  let next = `${root}${entity}${qs ? '?' + qs : ''}`;

  const t0 = Date.now();
  const s = await login(conn);
  const value = [];
  let pages = 0;
  try {
    while (next && value.length < maxRecords) {
      const res = await request(next, {
        headers: { Cookie: s.cookie, Prefer: `odata.maxpagesize=${pageSize}` },
        tls: conn.tls,
        timeoutMs: 120000,
      });
      if (res.status !== 200) throw new Error(`Leitura de ${entity} falhou na página ${pages + 1}: ${odataError(res)}${res.status === 401 ? ` [cookies recebidos no login: ${s.cookieNames.join(', ') || 'nenhum'}]` : ''}`);
      value.push(...(res.json?.value || []));
      pages++;
      const link = res.json?.['odata.nextLink'] ?? res.json?.['@odata.nextLink'];
      next = link ? new URL(link, root).href : null;
    }
  } finally {
    await logout(conn, s);
  }
  const truncated = Boolean(next);
  return {
    entity,
    count: Math.min(value.length, maxRecords),
    pages,
    truncated,
    ms: Date.now() - t0,
    extractedAt: new Date().toISOString(),
    value: value.slice(0, maxRecords),
  };
}
