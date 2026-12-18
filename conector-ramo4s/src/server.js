#!/usr/bin/env node
// Modo servidor: roda no SAP BTP, num servidor da RAMO 4 ou na rede do cliente.
//
//   GET  /            tela própria do conector (alternativa ao artefato)
//   GET  /health      verificação de vida
//   POST /api/<op>    API REST (Authorization: Bearer <CONNECTOR_TOKEN>)
//   POST /mcp         servidor MCP remoto (Streamable HTTP, sem estado)
//
// /mcp tem dois modos de acesso:
//   - OAuth (PUBLIC_URL + OAUTH_SECRET definidos): para cadastrar como conector
//     personalizado no claude.ai. Consultores entram com usuário e senha do config.json.
//   - Token fixo (CONNECTOR_TOKEN): testes e uso fora do claude.ai.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { rateLimit } from 'express-rate-limit';

// No modo servidor, credenciais digitadas na chamada ficam desligadas por padrão:
// só perfis configurados. Ligue com ALLOW_INLINE_CREDENTIALS=true.
process.env.ALLOW_INLINE_CREDENTIALS ??= 'false';

const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { mcpAuthRouter, getOAuthProtectedResourceMetadataUrl } = await import('@modelcontextprotocol/sdk/server/auth/router.js');
const { requireBearerAuth } = await import('@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js');
const { createMcpServer } = await import('./mcp.js');
const { OPERATIONS, runOperation } = await import('./operations.js');
const { createOAuthProvider } = await import('./oauth.js');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '127.0.0.1';
const TOKEN = process.env.CONNECTOR_TOKEN || '';
const PUBLIC_URL = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
const OAUTH_SECRET = process.env.OAUTH_SECRET || '';
const OAUTH = Boolean(PUBLIC_URL && OAUTH_SECRET);
const LOCAL = ['127.0.0.1', 'localhost', '::1'].includes(HOST);

// Ferramentas expostas no servidor (padrão: só S/4). Para o B1, o Service Layer precisa
// ser alcançável pelo servidor; inclua b1_testar_conexao,b1_extrair em SERVER_TOOLS.
const TOOLS = (process.env.SERVER_TOOLS || 'listar_perfis,s4_testar_conexao,s4_ler_tabela,s4_enviar_registros')
  .split(',').map((s) => s.trim()).filter((s) => OPERATIONS[s]);

if (!TOKEN && !OAUTH && !LOCAL) {
  console.error('Fora de 127.0.0.1, defina CONNECTOR_TOKEN e/ou PUBLIC_URL + OAUTH_SECRET.');
  process.exit(1);
}

const UI = fs.readFileSync(fileURLToPath(new URL('../public/index.html', import.meta.url)));

function staticTokenOk(req) {
  if (!TOKEN) return LOCAL && !OAUTH; // sem token, só em 127.0.0.1
  const got = Buffer.from(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''));
  const want = Buffer.from(TOKEN);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

function log(req, status, ms, extra = '') {
  // Nunca registra corpo nem cabeçalhos: podem conter senhas.
  console.log(`${new Date().toISOString()} ${req.method} ${req.path} ${status} ${ms}ms${extra ? ' ' + extra : ''}`);
}

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1); // atrás do roteador do BTP / proxy reverso

app.get(['/', '/index.html'], (req, res) => {
  res.set({
    'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'",
    'X-Frame-Options': 'DENY',
  }).type('html').send(UI);
});
app.get('/health', (req, res) => res.json({ ok: true, name: 'conector-ramo4s', version: '0.2.0', oauth: OAUTH, tools: TOOLS }));

// ---------- OAuth (conector personalizado do claude.ai) ----------
let provider;
const mcpUrl = new URL((PUBLIC_URL || `http://${HOST}:${PORT}`) + '/mcp');
if (OAUTH) {
  provider = createOAuthProvider({ secret: OAUTH_SECRET, resourceUrl: mcpUrl.href });
  app.use(mcpAuthRouter({
    provider,
    issuerUrl: new URL(PUBLIC_URL),
    resourceServerUrl: mcpUrl,
    scopesSupported: ['s4'],
    resourceName: 'Conector RAMO4S',
  }));
  app.post('/login',
    rateLimit({ windowMs: 15 * 60 * 1000, limit: 20, standardHeaders: true, legacyHeaders: false }),
    express.urlencoded({ extended: false, limit: '10kb' }),
    (req, res) => provider.handleLogin(req.body, res).catch((e) => { console.error(e); res.status(500).send('Erro no login.'); }));
}

// ---------- MCP remoto ----------
const mcpAuth = (req, res, next) => {
  if (staticTokenOk(req)) return next();
  if (!OAUTH) return res.status(401).json({ error: 'Token do conector ausente ou incorreto.' });
  return bearer(req, res, next);
};
const bearer = OAUTH ? requireBearerAuth({ verifier: provider, resourceMetadataUrl: getOAuthProtectedResourceMetadataUrl(mcpUrl) }) : null;

app.post('/mcp', mcpAuth, express.json({ limit: '50mb' }), async (req, res) => {
  const t0 = Date.now();
  try {
    const mcp = createMcpServer({ tools: TOOLS });
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    res.on('close', () => { transport.close(); mcp.close(); });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, req.body);
    log(req, res.statusCode, Date.now() - t0, req.auth?.extra?.user ? `user=${req.auth.extra.user}` : '');
  } catch (e) {
    log(req, 500, Date.now() - t0, e.message);
    if (!res.headersSent) res.status(500).json({ error: e.message });
  }
});
app.all('/mcp', (req, res) => res.status(405).set('Allow', 'POST').json({ error: 'Use POST.' }));

// ---------- API REST (tela própria e integrações) ----------
const apiAuth = (req, res, next) => (staticTokenOk(req) ? next() : res.status(401).json({ error: 'Token do conector ausente ou incorreto.' }));
app.get('/api/operacoes', apiAuth, (req, res) => {
  res.json(Object.fromEntries(TOOLS.map((k) => [k, { title: OPERATIONS[k].title, description: OPERATIONS[k].description }])));
});
app.post('/api/:op', apiAuth, express.json({ limit: '50mb' }), async (req, res) => {
  const t0 = Date.now();
  const op = req.params.op;
  if (!TOOLS.includes(op)) return res.status(404).json({ error: `Operação não disponível neste conector: ${op}` });
  try {
    const result = await runOperation(op, req.body);
    log(req, 200, Date.now() - t0);
    res.set('Cache-Control', 'no-store').json(result);
  } catch (e) {
    const msg = e.issues ? 'Entrada inválida: ' + e.issues.map((x) => `${x.path.join('.') || '(raiz)'} ${x.message}`).join('; ') : e.message;
    log(req, 422, Date.now() - t0);
    res.status(422).json({ error: msg });
  }
});

app.use((err, req, res, next) => { // JSON inválido, corpo grande demais etc.
  if (res.headersSent) return next(err);
  res.status(err.status || 400).json({ error: err.type === 'entity.too.large' ? 'Corpo maior que 50 MB.' : 'Requisição inválida: ' + err.message });
});
app.use((req, res) => res.status(404).json({ error: 'Rota não encontrada.' }));

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(PORT, HOST, () => console.log(`conector-ramo4s ouvindo em http://${HOST}:${PORT} · OAuth ${OAUTH ? 'ligado (' + PUBLIC_URL + ')' : 'desligado'} · ferramentas: ${TOOLS.join(', ')}`));
}
