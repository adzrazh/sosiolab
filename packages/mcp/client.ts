import type { McpCredentialConfig } from '../../apps/mcp/config.js';

/** Trusted client byte lane. Neither this configuration nor the Buffer belongs in model tool arguments. */
export async function transferMediaBytes(config: McpCredentialConfig, uploadId: string, bytes: Buffer): Promise<void> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(uploadId) || bytes.length < 1 || bytes.length > 5 * 1024 * 1024) throw new Error('upload_transfer_invalid');
  const origin = new URL(config.origin);
  if (origin.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(origin.hostname) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new Error('upload_configuration_invalid');
  try {
    const result = await fetch(new URL(`/internal/ai/uploads/${uploadId}/bytes`, origin), { method: 'PUT', headers: { authorization: `Bearer ${config.token}`, 'content-type': 'application/octet-stream' }, body: new Uint8Array(bytes), redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!result.ok) throw new Error('upload_transfer_failed');
    await result.body?.cancel();
  } catch { throw new Error('upload_transfer_failed'); }
}
