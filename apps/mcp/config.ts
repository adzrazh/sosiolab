import { readFile, lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export interface McpCredentialConfig { token: string; principal_id: string; credential_id: string; origin: string }
/** Operator configuration only: never expose this loader or its path as an MCP tool. */
export async function readMcpCredentialConfig(path: string | undefined): Promise<McpCredentialConfig> {
  if (!path || !isAbsolute(path)) throw new Error('mcp_configuration_invalid');
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 16384) throw new Error('mcp_configuration_invalid');
  const data = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
  if (typeof data.token !== 'string' || data.token.length < 40 || data.token.length > 512 || typeof data.principal_id !== 'string' || typeof data.credential_id !== 'string' || typeof data.origin !== 'string') throw new Error('mcp_configuration_invalid');
  const origin = new URL(data.origin);
  if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('mcp_configuration_invalid');
  return { token: data.token, principal_id: data.principal_id, credential_id: data.credential_id, origin: origin.origin };
}
