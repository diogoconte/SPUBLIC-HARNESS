// Configuração do conector: perfis de conexão e hosts permitidos.
//
// Os perfis ficam num JSON no próprio conector (CONNECTOR_CONFIG, padrão
// ./config.json). As senhas não ficam no JSON: cada perfil aponta para uma
// variável de ambiente (passwordEnv). Assim o artefato e o Claude só enviam o
// NOME do perfil e a senha nunca sai da máquina/rede onde o conector roda.
import fs from 'node:fs';
import path from 'node:path';

let cached;
export function loadConfig() {
  if (cached) return cached;
  const file = process.env.CONNECTOR_CONFIG || path.resolve('config.json');
  let cfg = {};
  if (fs.existsSync(file)) cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.b1 ??= {};
  cfg.s4 ??= {};
  cfg.allowedHosts ??= (process.env.ALLOWED_HOSTS || '').split(',').map((s) => s.trim()).filter(Boolean);
  // Credenciais digitadas na chamada (sem perfil): liberado por padrão no modo
  // local (stdio). No modo HTTP o servidor desliga, a menos que ALLOW_INLINE_CREDENTIALS=true.
  cfg.allowInlineCredentials ??= process.env.ALLOW_INLINE_CREDENTIALS !== 'false';
  cached = cfg;
  return cfg;
}
export function resetConfig() { cached = undefined; }

const env = (name) => (name ? process.env[name] : undefined);

function secret(p, label) {
  if (p.password) return p.password;
  if (p.passwordEnv && process.env[p.passwordEnv]) return process.env[p.passwordEnv];
  throw new Error(`Senha do perfil ${label} não encontrada (defina a variável de ambiente ${p.passwordEnv || '?'}).`);
}

function checkHost(url, cfg) {
  if (!cfg.allowedHosts.length) return;
  const host = new URL(url).hostname.toLowerCase();
  const ok = cfg.allowedHosts.some((h) => {
    h = h.toLowerCase();
    return h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h;
  });
  if (!ok) throw new Error(`Host ${host} não está na lista allowedHosts do conector.`);
}

function inlineAllowed(cfg) {
  if (!cfg.allowInlineCredentials) throw new Error('Este conector só aceita perfis configurados (credenciais na chamada estão desligadas). Informe "profile".');
}

/** Resolve a conexão B1 a partir de { profile } ou dos campos informados. */
export function resolveB1(input) {
  const cfg = loadConfig();
  let c;
  if (input.profile) {
    const p = cfg.b1[input.profile];
    if (!p) throw new Error(`Perfil B1 "${input.profile}" não existe. Perfis: ${Object.keys(cfg.b1).join(', ') || 'nenhum'}.`);
    c = { url: p.url, companyDb: p.companyDb || env(p.companyDbEnv), user: p.user || env(p.userEnv), password: secret(p, input.profile), tls: p.tls || {} };
  } else {
    inlineAllowed(cfg);
    c = { url: input.url, companyDb: input.companyDb, user: input.user, password: input.password, tls: { insecure: !!input.insecureTls } };
  }
  if (!c.url) throw new Error('Informe a URL do Service Layer ou um perfil.');
  checkHost(c.url, cfg);
  return c;
}

/** Resolve a conexão S/4 + caminho do serviço a partir de { profile } ou dos campos. */
export function resolveS4(input) {
  const cfg = loadConfig();
  let c;
  if (input.profile) {
    const p = cfg.s4[input.profile];
    if (!p) throw new Error(`Perfil S/4 "${input.profile}" não existe. Perfis: ${Object.keys(cfg.s4).join(', ') || 'nenhum'}.`);
    c = { tenant: p.tenant, servicePath: input.servicePath || p.servicePath, user: p.user || env(p.userEnv), password: secret(p, input.profile), tls: p.tls || {} };
  } else {
    inlineAllowed(cfg);
    c = { tenant: input.tenant, servicePath: input.servicePath, user: input.user, password: input.password, tls: {} };
  }
  if (!c.tenant) throw new Error('Informe a URL do tenant ou um perfil.');
  checkHost(c.tenant, cfg);
  return c;
}

/** Lista perfis sem expor senhas. */
export function listProfiles() {
  const cfg = loadConfig();
  return {
    b1: Object.entries(cfg.b1).map(([name, p]) => ({ name, url: p.url, companyDb: p.companyDb || env(p.companyDbEnv) || null, user: p.user || env(p.userEnv) || null })),
    s4: Object.entries(cfg.s4).map(([name, p]) => ({ name, tenant: p.tenant, servicePath: p.servicePath, user: p.user || (p.userEnv && process.env[p.userEnv]) || null })),
    allowedHosts: cfg.allowedHosts,
    inlineCredentials: cfg.allowInlineCredentials,
  };
}
