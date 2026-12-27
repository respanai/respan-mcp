import { createMcpHandler } from '../../lib/shared/mcp-handler.js';

// Kept as an alias for /mcp, which now serves the API v2 surface as well.
export default createMcpHandler(
  'https://api.respan.ai',
  '/.well-known/oauth-protected-resource/mcp/v2',
  'platform',
  { surface: 'v2' },
);
