import { createMcpHandler } from '../../lib/shared/mcp-handler.js';

// The API v2 tools that only read (GET operations), for every credential.
export default createMcpHandler(
  'https://api.respan.ai',
  '/.well-known/oauth-protected-resource/mcp/v2/readonly',
  'platform',
  { surface: 'v2', readOnlyEndpointPath: '/mcp/v2/readonly' },
);
