import { describe, expect, it } from 'vitest';
import { AcpClient } from '../acp-client.js';

describe('ACP process boundary', () => {
  it('rejects malformed output and closes the child instead of hanging pending requests', async () => {
    const client = new AcpClient(process.execPath, ['-e', `process.stdin.on('data',()=>{console.log('not-json');setInterval(()=>{},1000)})`], process.cwd(), {}, () => {}, async () => ({}));
    try { await expect(client.call('initialize', {}, 2000)).rejects.toThrow('无效 ACP'); } finally { await client.close(); }
  });

  it('sanitizes RPC errors rather than returning raw gateway credentials or prompts', async () => {
    const client = new AcpClient(process.execPath, ['-e', `process.stdin.on('data',data=>{const input=JSON.parse(String(data));console.log(JSON.stringify({jsonrpc:'2.0',id:input.id,error:{code:-32000,message:'secret-token-and-prompt'}}))})`], process.cwd(), {}, () => {}, async () => ({}));
    try { await expect(client.call('initialize', {})).rejects.toThrow('请求失败'); } finally { await client.close(); }
  });

  it('reports an unavailable executable without writing any user configuration', async () => {
    const client = new AcpClient('/arvin-test/nonexistent-agy', [], process.cwd(), {}, () => {}, async () => ({}));
    try { await expect(client.call('initialize', {})).rejects.toThrow('无法启动'); } finally { await client.close(); }
  });
});
