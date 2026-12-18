#!/usr/bin/env node
// Modo local: o conector roda no computador do consultor (dentro da rede/VPN do
// cliente) como servidor MCP local do app Claude. O artefato o chama como
// "host:conector-ramo4s".
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp.js';

const server = createMcpServer();
await server.connect(new StdioServerTransport());
console.error('conector-ramo4s (MCP local) pronto.');
