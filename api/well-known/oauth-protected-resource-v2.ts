import type { VercelRequest, VercelResponse } from '@vercel/node';
import { SUPPORTED_SCOPES } from '../../lib/oauth/scopes.js';

// Metadata for /mcp/v2: the same sign-in as /mcp (lib/oauth/config.ts).
export default function handler(_req: VercelRequest, res: VercelResponse) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'MCP-Protocol-Version');

  if (_req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  const origin = (process.env.MCP_PUBLIC_BASE_URL || 'https://mcp.respan.ai').replace(/\/+$/, '');

  return res.status(200).json({
    resource: `${origin}/mcp/v2`,
    authorization_servers: [origin],
    scopes_supported: [...SUPPORTED_SCOPES],
  });
}
