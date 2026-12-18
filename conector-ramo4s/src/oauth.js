// Servidor OAuth 2.1 embutido, para o conector ser cadastrado como conector
// personalizado no claude.ai (Dynamic Client Registration + PKCE S256).
//
// - Usuários: os consultores listados em config.json ("users"), com senha em hash
//   scrypt (gere com: node src/hash-password.js). Provisório: o ideal é trocar
//   por login no Microsoft Entra ou SAP IAS da RAMO 4 (a confirmar).
// - Sem banco: client_id, access token e refresh token são assinados com
//   OAUTH_SECRET (HMAC-SHA256). Só os códigos de autorização (5 min) e os refresh
//   tokens já usados ficam em memória; reiniciar o conector não desconecta ninguém,
//   mas a detecção de reuso de refresh token vale só enquanto o processo vive.
import crypto from 'node:crypto';
import { loadConfig } from './config.js';
import { InvalidGrantError, InvalidTokenError } from '@modelcontextprotocol/sdk/server/auth/errors.js';

const ACCESS_TTL = 3600;            // 1 hora
const REFRESH_TTL = 30 * 24 * 3600; // 30 dias
const CODE_TTL = 300;               // 5 minutos
const LOGIN_TTL = 900;              // tela de login vale 15 minutos

const b64 = (b) => Buffer.from(b).toString('base64url');

export function createSigner(secret) {
  if (!secret || secret.length < 32) throw new Error('OAUTH_SECRET precisa ter pelo menos 32 caracteres.');
  const mac = (s) => crypto.createHmac('sha256', secret).update(s).digest('base64url');
  return {
    mac,
    sign(obj) { const p = b64(JSON.stringify(obj)); return `${p}.${mac(p)}`; },
    verify(token) {
      if (typeof token !== 'string') return null;
      const [p, s] = token.split('.');
      if (!p || !s) return null;
      const want = Buffer.from(mac(p));
      const got = Buffer.from(s);
      if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
      try { return JSON.parse(Buffer.from(p, 'base64url').toString('utf8')); } catch { return null; }
    },
  };
}

// ---------- senhas dos consultores ----------
export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, 32);
  return `scrypt$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}
export function checkPassword(pw, stored) {
  const [alg, salt, hash] = String(stored || '').split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, 'base64url'), 32);
  const want = Buffer.from(hash, 'base64url');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}
function findUser(login) {
  const users = loadConfig().users || [];
  return users.find((u) => u.login && u.login.toLowerCase() === String(login || '').trim().toLowerCase());
}
// Hash fixo para gastar o mesmo tempo quando o usuário não existe.
const DUMMY = hashPassword(crypto.randomBytes(8).toString('hex'));
// Senha do consultor: hash no config (passwordHash) ou variável de ambiente
// (passwordEnv, ex.: definida com cf set-env no BTP). Compara sempre em tempo constante.
const envHashes = new Map();
function userPasswordOk(user, pw) {
  let stored = user?.passwordHash;
  if (!stored && user?.passwordEnv && process.env[user.passwordEnv]) {
    const plain = process.env[user.passwordEnv];
    if (!envHashes.has(user.passwordEnv) || envHashes.get(user.passwordEnv).plain !== plain) {
      envHashes.set(user.passwordEnv, { plain, hash: hashPassword(plain) });
    }
    stored = envHashes.get(user.passwordEnv).hash;
  }
  return checkPassword(pw, stored || DUMMY) && Boolean(stored);
}

// O navegador aplica form-action também ao redirect que vem depois do POST do
// login, então a origem do redirect_uri (ex.: https://claude.ai) precisa estar liberada.
function loginCsp(redirectUri) {
  let origin = '';
  try { const u = new URL(redirectUri); if (/^https?:$/.test(u.protocol)) origin = ' ' + u.origin; } catch { /* sem origem extra */ }
  return `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'${origin}; frame-ancestors 'none'`;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export function createOAuthProvider({ secret, resourceUrl }) {
  const sig = createSigner(secret);
  const now = () => Math.floor(Date.now() / 1000);
  const codes = new Map();
  const usedRefresh = new Map(); // jti -> exp

  const sweep = () => {
    const t = now();
    for (const [k, v] of codes) if (v.exp < t) codes.delete(k);
    for (const [k, exp] of usedRefresh) if (exp < t) usedRefresh.delete(k);
  };

  const clientsStore = {
    getClient(clientId) {
      const c = sig.verify(clientId);
      if (!c || c.typ !== 'client') return undefined;
      const info = { ...c.meta, client_id: clientId, client_id_issued_at: c.iat };
      if (info.token_endpoint_auth_method !== 'none') {
        info.client_secret = sig.mac('secret:' + clientId);
        info.client_secret_expires_at = 0;
      }
      return info;
    },
    registerClient(client) {
      const { client_secret, client_secret_expires_at, ...meta } = client;
      const clientId = sig.sign({ typ: 'client', iat: now(), meta });
      return clientsStore.getClient(clientId);
    },
  };

  function issueTokens(clientId, user, scopes, resource) {
    const t = now();
    const access = sig.sign({ typ: 'access', sub: user, cid: clientId, scp: scopes, aud: resource, iat: t, exp: t + ACCESS_TTL, jti: crypto.randomUUID() });
    const refresh = sig.sign({ typ: 'refresh', sub: user, cid: clientId, scp: scopes, aud: resource, iat: t, exp: t + REFRESH_TTL, jti: crypto.randomUUID() });
    return { access_token: access, token_type: 'bearer', expires_in: ACCESS_TTL, refresh_token: refresh, scope: (scopes || []).join(' ') };
  }

  function loginPage(req, error) {
    const host = (() => { try { return new URL(req.redirectUri).host; } catch { return '?'; } })();
    return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Entrar · Conector RAMO4S</title>
<style>body{margin:0;font:16px/1.5 system-ui,Segoe UI,Arial,sans-serif;background:#0f2a4a;color:#1d2430;display:grid;place-items:center;min-height:100vh}
form{background:#fff;border-radius:10px;padding:28px;width:min(380px,92vw)}h1{font-size:20px;margin:0 0 4px}p{margin:0 0 16px;color:#5b6575;font-size:14px}
label{display:block;font-size:13px;color:#5b6575;margin:12px 0 4px}input{width:100%;box-sizing:border-box;padding:10px;border:1px solid #c9d0da;border-radius:6px;font:inherit}
button{margin-top:18px;width:100%;padding:11px;border:0;border-radius:6px;background:#0b5cad;color:#fff;font:inherit;cursor:pointer}.err{background:#fdecea;color:#b42318;padding:8px 10px;border-radius:6px;font-size:14px}</style></head>
<body><form method="post" action="login" autocomplete="on"><h1>Conector RAMO4S</h1>
<p>Entre com seu usuário de consultor para liberar o acesso de <b>${esc(host)}</b> ao conector.</p>
${error ? `<div class="err" role="alert">${esc(error)}</div>` : ''}
<input type="hidden" name="req" value="${esc(req.token)}">
<label for="u">Usuário</label><input id="u" name="login" autocomplete="username" required autofocus>
<label for="p">Senha</label><input id="p" name="password" type="password" autocomplete="current-password" required>
<button type="submit">Entrar e permitir</button></form></body></html>`;
  }

  const provider = {
    clientsStore,

    // GET/POST /authorize (validado pelo SDK): mostra a tela de login.
    async authorize(client, params, res) {
      const req = { typ: 'login', cid: client.client_id, redirectUri: params.redirectUri, cc: params.codeChallenge, state: params.state, scp: params.scopes || [], res: params.resource?.href || resourceUrl, exp: now() + LOGIN_TTL };
      req.token = sig.sign(req);
      res.set('Content-Security-Policy', loginCsp(params.redirectUri));
      res.status(200).type('html').send(loginPage(req));
    },

    // POST /login: confere usuário e senha e devolve o código ao claude.ai.
    async handleLogin(body, res) {
      const req = sig.verify(body?.req);
      if (!req || req.typ !== 'login' || req.exp < now()) return res.status(400).type('html').send('Pedido de login expirado. Volte ao claude.ai e conecte de novo.');
      req.token = body.req;
      const user = findUser(body.login);
      const ok = userPasswordOk(user, body.password) && !!user && !user.disabled;
      if (!ok) return res.status(401).set('Content-Security-Policy', loginCsp(req.redirectUri)).type('html').send(loginPage(req, 'Usuário ou senha incorretos.'));
      sweep();
      const code = crypto.randomBytes(32).toString('base64url');
      codes.set(code, { cid: req.cid, redirectUri: req.redirectUri, cc: req.cc, scp: req.scp, res: req.res, sub: user.login, exp: now() + CODE_TTL });
      const u = new URL(req.redirectUri);
      u.searchParams.set('code', code);
      if (req.state) u.searchParams.set('state', req.state);
      console.log(`${new Date().toISOString()} login OAuth ok: ${user.login}`);
      res.redirect(302, u.href);
    },

    async challengeForAuthorizationCode(client, code) {
      const c = codes.get(code);
      if (!c || c.cid !== client.client_id || c.exp < now()) throw new InvalidGrant('Código de autorização inválido ou expirado.');
      return c.cc;
    },

    async exchangeAuthorizationCode(client, code, _verifier, redirectUri) {
      const c = codes.get(code);
      codes.delete(code); // uso único
      if (!c || c.cid !== client.client_id || c.exp < now()) throw new InvalidGrant('Código de autorização inválido ou expirado.');
      if (redirectUri && redirectUri !== c.redirectUri) throw new InvalidGrant('redirect_uri diferente do pedido de autorização.');
      return issueTokens(client.client_id, c.sub, c.scp, c.res);
    },

    async exchangeRefreshToken(client, refreshToken) {
      const r = sig.verify(refreshToken);
      if (!r || r.typ !== 'refresh' || r.cid !== client.client_id || r.exp < now()) throw new InvalidGrant('Refresh token inválido ou expirado.');
      if (usedRefresh.has(r.jti)) throw new InvalidGrant('Refresh token já usado.');
      const u = findUser(r.sub);
      if (!u || u.disabled) throw new InvalidGrant('Usuário desativado.');
      sweep();
      usedRefresh.set(r.jti, r.exp); // rotação: o antigo deixa de valer
      return issueTokens(client.client_id, r.sub, r.scp, r.aud);
    },

    async verifyAccessToken(token) {
      const a = sig.verify(token);
      if (!a || a.typ !== 'access' || a.exp < now()) throw new InvalidToken('Token inválido ou expirado.');
      if (resourceUrl && a.aud && a.aud !== resourceUrl) throw new InvalidToken('Token emitido para outro recurso.');
      const u = findUser(a.sub);
      if (!u || u.disabled) throw new InvalidToken('Usuário desativado.');
      return { token, clientId: a.cid, scopes: a.scp || [], expiresAt: a.exp, extra: { user: a.sub } };
    },
  };
  return provider;
}

// Erros no formato que o SDK converte em respostas OAuth (invalid_grant / invalid_token).
class InvalidGrant extends InvalidGrantError {}
class InvalidToken extends InvalidTokenError {}
