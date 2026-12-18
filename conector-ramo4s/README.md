# Conector RAMO4S · SAP Business One → S/4HANA Cloud Public Edition

Serviço pequeno (Node.js 20+) que faz as chamadas que o extrator no claude.ai não consegue fazer sozinho. A página do artefato não pode chamar servidores externos; ela chama as ferramentas deste conector, e quem faz a chamada de rede é o claude.ai.

**Primeira versão (modo misto):** o S/4HANA vai pelo conector, publicado num servidor e cadastrado como conector personalizado no claude.ai, para qualquer consultor com acesso. O B1 entra no extrator por arquivo JSON do Service Layer.

| Ferramenta | O que faz | No servidor |
|---|---|---|
| `listar_perfis` | Lista os perfis de conexão configurados (sem senhas). | sim |
| `s4_testar_conexao` | Lê o documento do serviço OData no tenant com o usuário de comunicação e lista os entity sets. Explica 401/403/404. | sim |
| `s4_ler_tabela` | Lê uma CDS exposta via OData (I_Plant, I_StorageLocation, I_CompanyCode…) para as tabelas auxiliares. | sim |
| `s4_enviar_registros` | POST por registro em `A_Product` / `A_BusinessPartner`, com token CSRF e cookies, renovando o token se expirar. `simulate: true` não grava. | sim |
| `b1_testar_conexao` | Login e logout no Service Layer do B1. | não (modo local) |
| `b1_extrair` | Extrai `Items` ou `BusinessPartners`, seguindo a paginação. Devolve `{ value: [...] }`, o formato que o extrator importa. | não (modo local) |

Formas de rodar:

1. **Servidor com OAuth (padrão do extrator)**: `node src/server.js` com `PUBLIC_URL` e `OAUTH_SECRET`. Expõe `POST /mcp` para o claude.ai, com login dos consultores.
2. **API REST + tela própria**: o mesmo servidor, em `/` e `/api/<operação>`, com `CONNECTOR_TOKEN`.
3. **MCP local (stdio)**: `node src/stdio.js` no computador do consultor, com todas as ferramentas, inclusive B1. Só o dono do artefato consegue usar conectores locais no claude.ai, então este modo fica para testes e para a próxima versão do B1.

## Publicar no SAP BTP (Cloud Foundry) e cadastrar no claude.ai

**Subaccount da RAMO 4 (us10-001, space R4S):** já está tudo pronto em `manifest.yml` e `btp/`. Na pasta `conector-ramo4s`, rode `powershell -ExecutionPolicy Bypass -File btp\deploy-btp.ps1`. O script faz login, envia o app, gera os segredos, pergunta as senhas (escondidas) e inicia o conector em `https://r4s-conector-ramo4s.cfapps.us10-001.hana.ondemand.com`. Senhas de consultor e usuários de comunicação podem vir de variáveis de ambiente (`passwordEnv` no usuário, `userEnv`/`passwordEnv` no perfil), sem hash no arquivo.

Para outra subaccount, siga os passos abaixo.

1. Crie o `config.json` a partir de `config.example.json`:
   - `users`: um item por consultor. Gere o hash da senha com `npm run hash-password` (a senha não é mostrada).
   - `s4`: um perfil por cliente e API (ex.: `CLIENTEX_PRODUTOS`, `CLIENTEX_PARCEIROS`, `CLIENTEX_AUX`), com tenant, caminho do serviço, usuário de comunicação e o nome da variável de ambiente da senha (`passwordEnv`).
   - `allowedHosts`: deixe `*.s4hana.cloud.sap` para o conector só chamar tenants SAP.
2. Ajuste `PUBLIC_URL` no `manifest.yml` para a rota real do app e publique:

   ```bash
   npm install
   cf push --no-start
   cf set-env conector-ramo4s OAUTH_SECRET "$(node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))")"
   cf set-env conector-ramo4s CONNECTOR_TOKEN "<token da tela própria>"
   cf set-env conector-ramo4s CLIENTEX_PRODUTOS_PASSWORD "<senha>"
   cf start conector-ramo4s
   ```

3. Confira `https://<rota>/health`: deve mostrar `"oauth": true`.
4. No claude.ai, em **Configurações → Conectores → Adicionar conector personalizado**:
   - Nome: **`Conector RAMO4S`** (exatamente assim; é o nome que o extrator procura).
   - URL: `https://<rota>/mcp`. Deixe client ID e secret em branco (o conector usa registro dinâmico).
   - Ao conectar, abre a tela de login do conector: entre com o usuário de consultor.
   - Numa organização Team/Enterprise, um admin pode adicionar o conector uma vez para todos.
5. No extrator, em Cadastro do projeto, preencha o **Perfil no conector** de cada API (ex.: `CLIENTEX_PRODUTOS`) e use “Testar conexão”.

O claude.ai chama o conector a partir de `160.79.104.0/21`. Se houver firewall na frente, libere essa faixa.

Docker (fora do BTP): `docker build -t conector-ramo4s . && docker run -p 8787:8787 -e HOST=0.0.0.0 -e PUBLIC_URL=https://… -e OAUTH_SECRET=… -v $PWD/config.json:/app/config.json conector-ramo4s`.

## Segurança

- **Login OAuth embutido**: DCR, PKCE S256, access token de 1 hora, refresh token de 30 dias com rotação. Tokens assinados com `OAUTH_SECRET` (HMAC-SHA256); não há banco. Trocar o `OAUTH_SECRET` desconecta todos. Para tirar o acesso de um consultor, marque `"disabled": true` no `users` e reinicie.
- **Senhas do S/4 ficam no conector**, em variáveis de ambiente apontadas por `passwordEnv`. O extrator e o claude.ai só enviam o nome do perfil. Credenciais digitadas na chamada ficam desligadas no modo servidor (ligue com `ALLOW_INLINE_CREDENTIALS=true` só se aceitar que elas passem pelo claude.ai).
- `SERVER_TOOLS` limita as ferramentas expostas (padrão: só S/4).
- Login com limite de 20 tentativas a cada 15 minutos por IP.
- O conector nunca registra em log corpo, cabeçalhos ou senhas; registra o usuário que chamou cada `/mcp`.
- Mantenha 1 instância: códigos de autorização e a detecção de reuso de refresh token ficam em memória.

## Modo local (opcional, inclui B1)

```powershell
git clone https://github.com/diogoconte/SPUBLIC-HARNESS.git
cd SPUBLIC-HARNESS\conector-ramo4s
npm install
```

No app Claude desktop, Configurações → Desenvolvedor → Editar configuração (`%APPDATA%\Claude\claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "conector-ramo4s": {
      "command": "node",
      "args": ["C:\\Users\\<você>\\SPUBLIC-HARNESS\\conector-ramo4s\\src\\stdio.js"]
    }
  }
}
```

Nesse modo todas as ferramentas ficam disponíveis para o Claude no app, e credenciais digitadas na chamada são aceitas. Certificado autoassinado no Service Layer: `tls.caFile` no perfil, ou `insecureTls: true` só em teste.

## API REST e tela própria

`GET /` (tela), `GET /health`, `GET /api/operacoes`, `POST /api/<operação>`, com `Authorization: Bearer <CONNECTOR_TOKEN>`. Sem `CONNECTOR_TOKEN` e sem OAuth, o servidor só sobe em 127.0.0.1.

```bash
curl -X POST https://<rota>/api/s4_testar_conexao -H "Authorization: Bearer $CONNECTOR_TOKEN" \
  -H "Content-Type: application/json" -d '{"profile":"CLIENTEX_PRODUTOS"}'
```

## Premissas e pendências (a confirmar)

- Login dos consultores: usuários no `config.json` é provisório. O ideal é delegar ao Microsoft Entra ID ou ao SAP Cloud Identity Services da RAMO 4.
- Perfis por consultor: hoje todo consultor logado usa todos os perfis. Falta limitar perfis por usuário (cliente A não vê cliente B).
- Communication Arrangements: **SAP_COM_0009** (produtos, `API_PRODUCT_SRV`) e **SAP_COM_0008** (parceiros, `API_BUSINESS_PARTNER`).
- Tabelas auxiliares: o S/4 Public não expõe CDS como I_Plant por padrão. É preciso um serviço OData com essas views (custom CDS + Custom Communication Scenario). O nome `ZR4S_AUX_SRV` é um exemplo.
- Envio em lote: um POST por registro, em sequência. `$batch` fica para uma próxima versão se o volume exigir.
- B1 direto (próxima versão): exige alcançar a rede do cliente (SAP Cloud Connector, VPN) ou o modo local.
- Proxy corporativo de saída (HTTPS_PROXY) ainda não é suportado.

## Testes

```bash
npm test
```

Sobem um SAP falso (Service Layer e S/4 com Basic auth, CSRF, `__next`, erros OData) e cobrem as operações, a API REST, o MCP remoto e o fluxo OAuth completo como o claude.ai faz (descoberta, DCR, PKCE, login, token, refresh com rotação, tokens adulterados).
