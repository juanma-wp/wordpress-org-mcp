#!/usr/bin/env node

import { WordPressOrgMCPServer } from './index.js';
import { logger } from './logger.js';

const server = new WordPressOrgMCPServer();
server.run().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'Unknown startup error';
  logger.error('Failed to start MCP server', { message });
  process.exitCode = 1;
});
