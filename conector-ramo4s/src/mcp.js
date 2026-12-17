// Servidor MCP do conector: as mesmas operações, expostas como ferramentas.
// O artefato do extrator chama estas ferramentas pela capacidade "mcp" do claude.ai.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { OPERATIONS, runOperation } from './operations.js';

export const SERVER_NAME = 'conector-ramo4s';

// tools: lista de nomes a expor (padrão: todas).
export function createMcpServer({ tools } = {}) {
  const server = new McpServer({ name: SERVER_NAME, version: '0.1.0' });
  for (const [name, op] of Object.entries(OPERATIONS)) {
    if (tools && !tools.includes(name)) continue;
    server.registerTool(
      name,
      {
        title: op.title,
        description: op.description,
        inputSchema: op.input,
        annotations: { readOnlyHint: op.readOnly, destructiveHint: false, openWorldHint: true },
      },
      async (input) => {
        try {
          const result = await runOperation(name, input);
          return { content: [{ type: 'text', text: JSON.stringify(result) }] };
        } catch (e) {
          return { isError: true, content: [{ type: 'text', text: e.message }] };
        }
      },
    );
  }
  return server;
}
