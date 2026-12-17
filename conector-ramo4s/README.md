# Conector RAMO4S · SAP Business One → S/4HANA Cloud Public Edition

Serviço pequeno (Node.js 20+) que faz as chamadas que o extrator no claude.ai não consegue fazer sozinho:

| Ferramenta | O que faz |
|---|---|
| `listar_perfis` | Lista os perfis de conexão configurados (sem senhas). |
| `b1_testar_conexao` | Login e logout no Service Layer do B1. |
| `b1_extrair` | Extrai `Items` ou `BusinessPartners` (ou outra entidade), seguindo a paginação. Devolve `{ value: [...] }`, o formato que a tela Extração do extrator importa. |
| `s4_testar_conexao` | Lê o documento do serviço OData no tenant com o usuário de comunicação e lista os entity sets. Explica 401/403/404. |
| `s4_ler_tabela` | Lê uma CDS exposta via OData (I_Plant, I_StorageLocation, I_CompanyCode…) para as tabelas auxiliares. |
| `s4_enviar_registros` | POST por registro em `A_Product` / `A_BusinessPartner`, com token CSRF e cookies, renovando o token se expirar. Aceita o lote de “Planilha e API → Copiar lote completo”. `simulate: true` não grava. |

As mesmas operações ficam disponíveis de três formas:

1. **MCP local (stdio)**: `node src/stdio.js`. Roda no computador do consultor, dentro da VPN do cliente.
2. **MCP remoto**: `POST /mcp` no modo servidor.
3. **API REST + tela própria**: `node src/server.js` abre `http://127.0.0.1:8787` com uma tela para extrair, ler tabelas e enviar lotes.

## Como o artefato fala com o conector

O artefato roda no navegador do claude.ai, que bloqueia `fetch` para servidores externos. O caminho permitido é a capacidade **`mcp`** do artefato: a página chama ferramentas de um conector MCP do usuário, e quem faz a chamada de rede é o app Claude (local) ou o claude.ai (remoto), não a página.

- **Modo local (recomendado para começar).** O consultor instala o conector no próprio computador e o registra como servidor MCP local no app Claude desktop. O artefato declara `host:conector-ramo4s` e chama `b1_extrair`, `s4_ler_tabela` etc. As chamadas ao B1 saem do computador do consultor, que já está na rede/VPN do cliente. Só funciona com o artefato aberto no app Claude desktop, não no navegador.
- **Modo remoto.** O conector roda num servidor com HTTPS público (SAP BTP, nuvem da RAMO 4 ou DMZ do cliente) e é adicionado como conector personalizado no claude.ai. O claude.ai precisa alcançar a URL pela internet, então o B1 tem que estar acessível a partir desse servidor. **A confirmar:** o claude.ai exige OAuth ou URL sem autenticação para conectores personalizados; o token fixo (`CONNECTOR_TOKEN`) desta versão serve para a API REST e testes, mas provavelmente não para o cadastro no claude.ai.
- **Sem artefato.** A tela própria do conector (`/`) faz tudo e troca arquivos com o extrator: baixa o JSON do B1 para importar, copia a tabela auxiliar para colar, e recebe o lote JSON copiado do extrator.

## Instalação no computador do consultor (modo local, Windows)

Pré-requisitos: [Node.js 20 ou mais novo](https://nodejs.org) e o app Claude desktop.

1. Baixe o repositório e instale as dependências (PowerShell):

   ```powershell
   cd C:\Users\<você>
   git clone https://github.com/diogoconte/SPUBLIC-HARNESS.git
   cd SPUBLIC-HARNESS\conector-ramo4s
   npm install
   ```

2. No app Claude desktop, abra Configurações → Desenvolvedor → Editar configuração. Isso abre `%APPDATA%\Claude\claude_desktop_config.json`. Inclua:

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

3. Feche e abra o app Claude. Em Configurações → Desenvolvedor, o `conector-ramo4s` deve aparecer como em execução.
4. Conecte a VPN do cliente, abra o extrator **no app Claude desktop**, preencha o Cadastro do projeto (com as senhas) e use “Testar conexão”. Na primeira chamada o app pede para liberar o conector para a página. O envio ao S/4 pede confirmação a cada vez.

Nesse modo o artefato manda URL, usuário e senha digitados no Cadastro direto para o conector no seu computador; nada precisa de `config.json`. Perfis (abaixo) são opcionais e servem para a tela própria e o modo servidor.

No artefato, o conector se chama `host:conector-ramo4s`. Por enquanto só o dono do artefato consegue usar conectores locais, e só no app desktop: no navegador os botões mostram a mensagem de conector indisponível.

## Perfis e senhas

`config.json` (ver `config.example.json`) guarda URLs, bases e usuários. A senha fica numa variável de ambiente indicada em `passwordEnv`, nunca no JSON e nunca no artefato. O artefato e o Claude enviam só o nome do perfil.

- `allowedHosts`: lista de hosts que o conector pode chamar (aceita `*.s4hana.cloud.sap`). Recomendado em produção.
- Credenciais digitadas na chamada (sem perfil): permitidas no modo local; desligadas no modo servidor, a menos que `ALLOW_INLINE_CREDENTIALS=true`.
- Certificado autoassinado no Service Layer: informe o CA em `tls.caFile` do perfil. `tls.insecure: true` só para testes.
- O conector nunca registra em log corpo, cabeçalhos ou senhas.

## Modo servidor

```bash
CONNECTOR_TOKEN=um-segredo-longo HOST=0.0.0.0 PORT=8787 node src/server.js
```

Rotas: `GET /` (tela), `GET /health`, `GET /api/operacoes`, `POST /api/<operação>`, `POST /mcp`. Tudo menos `/` e `/health` exige `Authorization: Bearer <CONNECTOR_TOKEN>`. Sem token, o servidor só sobe em 127.0.0.1.

Exemplo:

```bash
curl -X POST http://127.0.0.1:8787/api/b1_extrair -H "Content-Type: application/json" \
  -d '{"profile":"CLIENTE_PRD","entity":"BusinessPartners"}' > bp.json
```

Docker: `docker build -t conector-ramo4s . && docker run -p 8787:8787 -e CONNECTOR_TOKEN=… -v $PWD/config.json:/app/config.json conector-ramo4s`.
SAP BTP (Cloud Foundry): `manifest.yml` é um rascunho.

## Premissas e pendências (a confirmar)

- Communication Arrangements: **SAP_COM_0009** (produtos, `API_PRODUCT_SRV`) e **SAP_COM_0008** (parceiros, `API_BUSINESS_PARTNER`). A confirmar no tenant.
- Tabelas auxiliares: o S/4 Public não expõe CDS como I_Plant por padrão. É preciso um serviço OData com essas views (custom CDS + Custom Communication Scenario, ou uma API padrão de valores). O nome `ZR4S_AUX_SRV` é um exemplo.
- Envio em lote: um POST por registro, em sequência. `$batch` fica para uma próxima versão se o volume exigir.
- No BTP, alcançar um B1 on-premise exige SAP Cloud Connector + serviço de Connectivity; esta versão ainda não usa o proxy do Connectivity.
- Proxy corporativo de saída (HTTPS_PROXY) ainda não é suportado.

## Testes

```bash
npm test
```

Os testes sobem um servidor falso que imita o Service Layer (login, cookies B1SESSION/ROUTEID, `odata.nextLink`) e o S/4 (Basic auth, token CSRF, `__next`, erros OData) e cobrem REST, MCP remoto e perfis.
