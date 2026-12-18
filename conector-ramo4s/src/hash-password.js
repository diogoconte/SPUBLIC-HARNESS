#!/usr/bin/env node
// Gera o hash de senha de um consultor para o campo "users" do config.json.
// Uso: node src/hash-password.js            (pergunta a senha sem mostrar)
import readline from 'node:readline';
import { hashPassword } from './oauth.js';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
rl._writeToOutput = (s) => { if (!rl.muted) rl.output.write(s); };
process.stdout.write('Senha do consultor: ');
rl.muted = true;
rl.question('', (pw) => {
  rl.close();
  process.stdout.write('\n');
  if (!pw || pw.length < 10) { console.error('Use pelo menos 10 caracteres.'); process.exit(1); }
  console.log(hashPassword(pw));
});
