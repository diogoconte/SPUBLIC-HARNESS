// Operações do conector. Usadas pelo servidor MCP (artefato/Claude) e pela API REST.
import { z } from 'zod';
import * as b1 from './b1.js';
import * as s4 from './s4.js';
import { resolveB1, resolveS4, listProfiles } from './config.js';

const b1Conn = {
  profile: z.string().optional().describe('Nome do perfil B1 configurado no conector (recomendado: a senha fica no conector).'),
  url: z.string().optional().describe('URL do Service Layer, ex.: https://servidor:50000/b1s/v1 (sem perfil).'),
  companyDb: z.string().optional().describe('CompanyDB da empresa no B1 (sem perfil).'),
  user: z.string().optional().describe('Usuário B1 (sem perfil).'),
  password: z.string().optional().describe('Senha B1 (sem perfil). Nunca é gravada nem registrada em log.'),
  insecureTls: z.boolean().optional().describe('Aceitar certificado autoassinado. Só para testes.'),
};

const s4Conn = {
  profile: z.string().optional().describe('Nome do perfil S/4 configurado no conector (recomendado).'),
  tenant: z.string().optional().describe('URL da API do tenant, ex.: https://my000000-api.s4hana.cloud.sap (sem perfil).'),
  user: z.string().optional().describe('Usuário de comunicação (sem perfil).'),
  password: z.string().optional().describe('Senha do usuário de comunicação (sem perfil). Nunca é gravada.'),
  servicePath: z.string().optional().describe('Caminho do serviço OData, ex.: /sap/opu/odata/sap/API_PRODUCT_SRV. Se omitido, usa o do perfil.'),
};

export const OPERATIONS = {
  listar_perfis: {
    title: 'Listar perfis de conexão',
    description: 'Lista os perfis de conexão B1 e S/4 configurados no conector, sem senhas.',
    input: {},
    readOnly: true,
    run: async () => listProfiles(),
  },

  b1_testar_conexao: {
    title: 'Testar conexão com o SAP Business One',
    description: 'Faz login e logout no Service Layer do SAP Business One para validar URL, base e usuário.',
    input: b1Conn,
    readOnly: true,
    run: async (i) => b1.testConnection(resolveB1(i)),
  },

  b1_extrair: {
    title: 'Extrair dados do SAP Business One',
    description: 'Extrai todos os registros de uma entidade do Service Layer (Items para produtos, BusinessPartners para clientes e fornecedores). Devolve { value: [...] }, o mesmo formato que a tela de Extração do extrator importa.',
    input: {
      ...b1Conn,
      entity: z.string().describe('Entidade do Service Layer: Items ou BusinessPartners (outras entidades também são aceitas).'),
      select: z.string().optional().describe('Campos ($select). Padrão: os campos que o extrator usa.'),
      filter: z.string().optional().describe("Filtro ($filter). Padrão para BusinessPartners: CardType ne 'cLid'."),
      maxRecords: z.number().int().positive().max(200000).optional().describe('Limite de registros (padrão 50000).'),
    },
    readOnly: true,
    run: async (i) => b1.extract(resolveB1(i), { entity: i.entity, select: i.select, filter: i.filter, maxRecords: i.maxRecords }),
  },

  s4_testar_conexao: {
    title: 'Testar serviço do S/4HANA',
    description: 'Lê o documento do serviço OData no tenant S/4HANA Cloud com o usuário de comunicação e lista os entity sets disponíveis.',
    input: s4Conn,
    readOnly: true,
    run: async (i) => { const c = resolveS4(i); return s4.testConnection(c, c.servicePath); },
  },

  s4_ler_tabela: {
    title: 'Ler tabela auxiliar do S/4HANA',
    description: 'Lê um entity set do S/4HANA (por exemplo uma CDS de valores como I_Plant, I_StorageLocation, I_CompanyCode) para preencher as tabelas auxiliares e o de-para.',
    input: {
      ...s4Conn,
      entitySet: z.string().describe('Entity set a ler, ex.: I_Plant.'),
      select: z.string().optional().describe('Campos ($select), ex.: Plant,PlantName.'),
      filter: z.string().optional().describe('Filtro ($filter).'),
      top: z.number().int().positive().max(50000).optional().describe('Máximo de linhas (padrão 5000).'),
    },
    readOnly: true,
    run: async (i) => { const c = resolveS4(i); return s4.readEntity(c, c.servicePath, i.entitySet, i); },
  },

  s4_enviar_registros: {
    title: 'Enviar registros ao S/4HANA',
    description: 'Cria registros no S/4HANA pela API OData (um POST por registro, com token CSRF). Use entitySet A_Product com API_PRODUCT_SRV ou A_BusinessPartner com API_BUSINESS_PARTNER. Aceita o lote copiado na tela "Planilha e API" do extrator. Com simulate=true apenas valida a conexão e o token, sem gravar.',
    input: {
      ...s4Conn,
      entitySet: z.string().describe('A_Product ou A_BusinessPartner.'),
      records: z.array(z.record(z.any())).min(1).max(5000).describe('Registros no formato da API (deep insert).'),
      simulate: z.boolean().optional().describe('true = não grava, só testa conexão e token. Padrão false.'),
      stopOnError: z.boolean().optional().describe('Parar no primeiro erro. Padrão false.'),
    },
    readOnly: false,
    run: async (i) => { const c = resolveS4(i); return s4.postRecords(c, c.servicePath, i.entitySet, i.records, i); },
  },
};

/** Valida a entrada com o schema da operação e executa. */
export async function runOperation(name, input) {
  const op = OPERATIONS[name];
  if (!op) throw new Error(`Operação desconhecida: ${name}`);
  const parsed = z.object(op.input).strict().parse(input ?? {});
  return op.run(parsed);
}
