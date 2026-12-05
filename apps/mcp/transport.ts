import type { JSONRPCMessage } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';

/** Let the SDK own framing/version negotiation; redact its validation errors at the outbound boundary. */
export class SafeStdioTransport extends StdioServerTransport {
  override async send(message: JSONRPCMessage): Promise<void> {
    if ('error' in message && [-32600, -32601, -32602, -32603, -32700].includes(message.error.code)) {
      return super.send({ ...message, error: { code: message.error.code, message: 'mcp_request_invalid' } });
    }
    if ('result' in message && message.result.isError === true) {
      const structured = message.result.structuredContent as { error?: { code?: unknown } } | undefined;
      const candidate = structured?.error?.code;
      const code = typeof candidate === 'string' && /^[a-z][a-z0-9_]{0,80}$/.test(candidate) ? candidate : 'payload_invalid';
      const response = { ok: false, error: { code } };
      return super.send({ ...message, result: { ...(typeof message.result.resultType === 'string' ? { resultType: message.result.resultType } : {}), isError: true, content: [{ type: 'text', text: JSON.stringify(response) }], structuredContent: response } });
    }
    return super.send(message);
  }
}
