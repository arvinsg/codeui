import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { AttachmentStore } from '../attachments.js';

const directories: string[] = [];
const png = Buffer.from('89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000000020001e221bc330000000049454e44ae426082', 'hex');

afterEach(() => { for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true }); });

describe('AttachmentStore', () => {
  it('stores validated image bytes per session and decorates history messages', () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'arvin-attachments-')); directories.push(root);
    const store = new AttachmentStore(root);
    const first = store.create('session-1', 'image/png', png);
    const second = store.create('session-1', 'image/png', png);
    store.bindMessage([first, second].map(item => store.get('session-1', item.id)), 'message-1');
    expect(store.get('session-1', first.id).data).toEqual(png);
    const messages = store.decorateMessages('session-1', [{ id: 'message-1', sessionId: 'session-1', role: 'user', createdAt: '', blocks: [] }]);
    expect(messages[0].blocks).toMatchObject([
      { kind: 'image', attachmentId: first.id },
      { kind: 'image', attachmentId: second.id },
    ]);
  });

  it('rejects mismatched content and cross-session attachment references', () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'arvin-attachments-')); directories.push(root);
    const store = new AttachmentStore(root);
    const image = store.create('session-1', 'image/png', png);
    expect(() => store.create('session-1', 'image/jpeg', png)).toThrow('格式不匹配');
    expect(() => store.resolve('session-2', [{ id: image.id, mimeType: 'image/png' }])).toThrow();
  });

  it('copies attachments to a forked session without retaining the source session identity', () => {
    const root = fs.mkdtempSync(path.join(tmpdir(), 'arvin-attachments-')); directories.push(root);
    const store = new AttachmentStore(root);
    const image = store.create('session-1', 'image/png', png);
    store.bindMessage([store.get('session-1', image.id)], 'message-1');
    store.copyTo('session-1', 'session-2');
    expect(store.get('session-2', image.id).data).toEqual(png);
    expect(store.decorateMessages('session-2', [{ id: 'message-1', sessionId: 'session-2', role: 'user', createdAt: '', blocks: [] }])[0].blocks).toMatchObject([{ kind: 'image', attachmentId: image.id }]);
  });
});
