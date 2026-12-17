// Diagnóstico: faz o mesmo login do conector, só que a partir deste computador.
// Uso: node btp/teste-b1-local.mjs   (pede a senha sem mostrar)
import readline from 'node:readline';
import { request } from '../src/http.js';

const url = 'https://solucoes.ramo.com.br:444/b1s/v2/Login';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
const ask = (q, hide) => new Promise((r) => { rl.muted = false; rl.question(q, (a) => { rl.muted = false; process.stdout.write(hide ? '\n' : ''); r(a); }); rl.muted = hide; });
rl._writeToOutput = (s) => { if (!rl.muted) rl.output.write(s); };
const db = (await ask('CompanyDB [SBODEMOBR_TST]: ')) || 'SBODEMOBR_TST';
const user = (await ask('Usuário [manager]: ')) || 'manager';
const pw = await ask('Senha: ', true);
rl.close();
console.log(`Enviando: CompanyDB=${db}, UserName=${user}, senha com ${pw.length} caracteres`);
const res = await request(url, { method: 'POST', body: { CompanyDB: db, UserName: user, Password: pw }, tls: { insecure: true } });
console.log('HTTP', res.status);
console.log('Server:', res.headers.server || '(não informado)');
console.log((res.text || '').replace(/"SessionId"\s*:\s*"[^"]+"/, '"SessionId":"(ok)"').slice(0, 400));
