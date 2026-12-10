import { createMcpHandler } from '../../lib/shared/mcp-handler.js';

// The API v2 tools: one per v2 operation, named by its operationId.
// /mcp keeps the classic tools, so saved tool names keep working there.
export default createMcpHandler(
  'https://api.respan.ai',
  '/.well-known/oauth-protected-resource/mcp/v2',
  'platform',
  { surface: 'v2' },
);
