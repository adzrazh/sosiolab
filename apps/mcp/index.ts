import { config } from 'dotenv';
import { resolve } from 'node:path';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import { createPool } from '../../packages/database/index.js';
import { readMcpCredentialConfig } from './config.js';
import { createMcpServer, mcpServices } from './server.js';
import { SafeStdioTransport } from './transport.js';

config({ quiet: true });
// stdout belongs exclusively to the SDK protocol. Do not launch this entry through an npm banner.
try {
  if (process.argv.length !== 2) throw new Error('mcp_configuration_invalid');
  const credential = await readMcpCredentialConfig(process.env.SOSIOLAB_MCP_CREDENTIAL_FILE);
  const pool = createPool();
  const services = mcpServices(pool, resolve(process.env.SOSIOLAB_MEDIA_ROOT ?? '.local/media'), resolve(process.env.SOSIOLAB_MCP_UPLOAD_ROOT ?? '.local/mcp-uploads'));
  const handle = serveStdio(() => createMcpServer(services, credential.token), { transport: new SafeStdioTransport(), onerror: () => process.stderr.write('mcp_transport_error\n') });
  let closing = false;
  const close = async () => {
    if (closing) return; closing = true;
    await handle.close(); await pool.end();
  };
  process.stdin.once('close', () => { void close(); });
  process.once('SIGINT', () => { void close(); });
  process.once('SIGTERM', () => { void close(); });
} catch {
  process.stderr.write('mcp_start_failed\n');
  process.exitCode = 1;
}
