// Cliente HTTP mínimo, sem dependências, com controle de TLS por conexão.
// O Service Layer do B1 costuma usar certificado autoassinado; por isso cada
// chamada aceita `tls.caFile` (recomendado) ou `tls.insecure` (só para testes).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';

const caCache = new Map();
function readCa(file) {
  if (!caCache.has(file)) caCache.set(file, fs.readFileSync(file));
  return caCache.get(file);
}

/**
 * @returns {Promise<{status:number, headers:object, text:string, json:any, setCookies:string[]}>}
 */
export function request(url, { method = 'GET', headers = {}, body, tls = {}, timeoutMs = 60000 } = {}) {
  const u = new URL(url);
  const lib = u.protocol === 'http:' ? http : https;
  const payload = body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body));
  const h = { Accept: 'application/json, text/plain, */*', 'User-Agent': 'conector-ramo4s/0.2', ...headers };
  if (payload !== undefined) {
    h['Content-Type'] ??= 'application/json';
    h['Content-Length'] = Buffer.byteLength(payload);
  }
  const opts = { method, headers: h };
  if (u.protocol === 'https:') {
    if (tls.caFile) opts.ca = readCa(tls.caFile);
    if (tls.insecure) opts.rejectUnauthorized = false;
  }
  return new Promise((resolve, reject) => {
    const req = lib.request(u, opts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json;
        try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
        const sc = res.headers['set-cookie'];
        resolve({ status: res.statusCode, headers: res.headers, text, json, setCookies: Array.isArray(sc) ? sc : sc ? [sc] : [] });
      });
    });
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`Tempo esgotado após ${timeoutMs / 1000}s: ${u.origin}`)));
    req.on('error', (e) => reject(friendlyNetError(e, u)));
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** Junta os Set-Cookie recebidos num cabeçalho Cookie. */
export function cookieHeader(setCookies) {
  return setCookies.map((c) => c.split(';')[0]).join('; ');
}

/** Extrai a mensagem de erro de respostas OData V2/V4 e do Service Layer. */
export function odataError(res) {
  const e = res.json?.error;
  const msg = e?.message?.value ?? e?.message ?? res.json?.message ?? (res.text || '').slice(0, 300);
  return `HTTP ${res.status}${msg ? ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)) : ''}`;
}

function friendlyNetError(e, u) {
  const map = {
    ENOTFOUND: 'endereço não encontrado (DNS)',
    ECONNREFUSED: 'conexão recusada (porta fechada ou serviço parado)',
    ETIMEDOUT: 'sem resposta (firewall ou rede)',
    ECONNRESET: 'conexão interrompida pelo servidor',
    DEPTH_ZERO_SELF_SIGNED_CERT: 'certificado autoassinado (informe o CA em caFile ou use insecureTls só em teste)',
    SELF_SIGNED_CERT_IN_CHAIN: 'certificado autoassinado na cadeia (informe o CA em caFile)',
    UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'certificado não verificável (informe o CA em caFile)',
    CERT_HAS_EXPIRED: 'certificado expirado',
    ERR_TLS_CERT_ALTNAME_INVALID: 'o certificado não corresponde ao nome do servidor',
  };
  const why = map[e.code] || e.message;
  const err = new Error(`Falha ao conectar em ${u.origin}: ${why}`);
  err.code = e.code;
  return err;
}
