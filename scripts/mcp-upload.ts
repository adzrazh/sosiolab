import {readFile,stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {readMcpCredentialConfig} from '../apps/mcp/config.js';
import {transferMediaBytes} from '../packages/mcp/client.js';
try {
  const [uploadId,file,...extra]=process.argv.slice(2);
  if(!uploadId||!file||extra.length)throw new Error('args');
  const config=await readMcpCredentialConfig(process.env.SOSIOLAB_MCP_CREDENTIAL_FILE);
  const path=resolve(file),info=await stat(path);
  if(!info.isFile()||info.size<1||info.size>5*1024*1024)throw new Error('size');
  await transferMediaBytes(config,uploadId,await readFile(path));
  process.stdout.write('Byte diterima. Finalize melalui MCP untuk membentuk aset tervalidasi.\n');
}catch{process.stderr.write('Transfer belum berhasil. Periksa credential privat, ID sesi, file dan web lokal.\n');process.exitCode=1;}
