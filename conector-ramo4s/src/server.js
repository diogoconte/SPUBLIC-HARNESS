#!/usr/bin/env node
// Modo servidor: roda na rede do cliente ou no SAP BTP e oferece
//   GET  /            tela própria do conector (alternativa ao artefato)
//   GET  /health      verificação de vida
//   POST /api/<op>    API REST com as mesmas operações (JSON)
//   POST /mcp         servidor MCP remoto (Streamable HTTP, sem estado)
// Toda rota, menos /health e a tela, exige o cabeçalho Authorization: Bearer <CONNECTOR_TOKEN>.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

// No modo servidor, credenciais digitadas na chamada ficam desligadas por padrão:
// só perfis configurados. Ligue com ALLOW_INLINE_CREDENTIALS=true.
process.env.ALLOW_INLINE_CREDENTIALS ??= 'false';

const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createMcpServer } = await import('./mcp.js');
const { OPERATIONS, runOperation } = await import('./operations.js');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const TOKEN = process.env.CONNECTOR_TOKEN || '';
const MAX_BODY = 50 * 1024 * 1024;
const LOCAL = ['127.0.0.1', 'localhost', '::1'].includes(HOST);

if (!TOKEN && !LOCAL) {
  console.error('Defina CONNECTOR_TOKEN para expor o conector fora de 127.0.0.1.');
  process.exit(1);
}

const UI = fs.readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)));

function authorized(req) {
  if (!TOKEN) return true; // só acontece em 127.0.0.1
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function send(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) { reject(new Error('Corpo maior que 50 MB.')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      const t = Buffer.concat(chunks).toString('utf8');
      try { resolve(t ? JSON.parse(t) : {}); } catch { reject(new Error('JSON inválido no corpo da requisição.')); }
    });
    req.on('error', reject);
  });
}

function log(req, status, ms, extra = '') {
  // Nunca registra corpo nem cabeçalhos: podem conter senhas.
  console.log(`${new Date().toISOString()} ${req.method} ${req.url.split('?')[0]} ${status} ${ms}ms ${extra}`);
}

export const server = http.createServer(async (req, res) => {
  const t0 = Date.now();
  const url = new URL(req.url, 'http://x');
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
        'X-Frame-Options': 'DENY',
      });
      return res.end(UI);
    }
    if (req.method === 'GET' && url.pathname === '/health') return send(res, 200, { ok: true, name: 'conector-ramo4s', version: '0.1.0' });

    if (!authorized(req)) { log(req, 401, Date.now() - t0); return send(res, 401, { error: 'Token do conector ausente ou incorreto.' }); }

    if (url.pathname === '/mcp') {
      if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
      const body = await readBody(req);
      const mcp = createMcpServer();
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      res.on('close', () => { transport.close(); mcp.close(); });
      await mcp.connect(transport);
      await transport.handleRequest(req, res, body);
      return log(req, res.statusCode, Date.now() - t0);
    }

    const m = url.pathname.match(/^\/api\/([a-z0-9_]+)$/);
    if (m && req.method === 'GET' && m[1] === 'operacoes') {
      return send(res, 200, Object.fromEntries(Object.entries(OPERATIONS).map(([k, o]) => [k, { title: o.title, description: o.description }])));
    }
    if (m && req.method === 'POST') {
      if (!OPERATIONS[m[1]]) return send(res, 404, { error: `Operação desconhecida: ${m[1]}` });
      const body = await readBody(req);
      try {
        const result = await runOperation(m[1], body);
        log(req, 200, Date.now() - t0);
        return send(res, 200, result);
      } catch (e) {
        const msg = e.issues ? 'Entrada inválida: ' + e.issues.map((x) => `${x.path.join('.') || '(raiz)'} ${x.message}`).join('; ') : e.message;
        log(req, 422, Date.now() - t0);
        return send(res, 422, { error: msg });
      }
    }
    send(res, 404, { error: 'Rota não encontrada.' });
  } catch (e) {
    log(req, 500, Date.now() - t0, e.message);
    if (!res.headersSent) send(res, 500, { error: e.message });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  server.listen(PORT, HOST, () => console.log(`conector-ramo4s ouvindo em http://${HOST}:${PORT}`));
}
