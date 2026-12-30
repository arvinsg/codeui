import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { config } from './config.js';
import type { DisplayMessage, ImageAttachmentRef, ImageBlock } from '../shared/types.js';

const MAX_IMAGE_SIZE = 12 * 1024 * 1024;
const MAX_IMAGES_PER_MESSAGE = 4;
const MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

type AttachmentMetadata = {
  id: string;
  sessionId: string;
  mimeType: string;
  size: number;
  createdAt: string;
  messageId?: string;
  order?: number;
};

export type StoredImageAttachment = AttachmentMetadata & { data: Buffer; filePath: string };

const validId = (value: string): boolean => /^[a-zA-Z0-9_-]{1,200}$/.test(value);

function sessionDirectory(root: string, sessionId: string): string {
  if (!validId(sessionId)) throw new Error('会话 ID 无效');
  return path.join(root, 'attachments', sessionId);
}

function metadataPath(directory: string, id: string): string {
  return path.join(directory, `${id}.json`);
}

function dataPath(directory: string, id: string): string {
  return path.join(directory, `${id}.bin`);
}

function verifyImage(mimeType: string, data: Buffer): void {
  if (!MIME_TYPES.has(mimeType)) throw new Error('仅支持 PNG、JPEG、WebP 和 GIF 图片');
  if (!data.length || data.length > MAX_IMAGE_SIZE) throw new Error('图片大小必须在 1 字节到 12 MB 之间');
  const png = mimeType === 'image/png' && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const jpeg = mimeType === 'image/jpeg' && data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
  const gif = mimeType === 'image/gif' && (data.subarray(0, 6).toString('ascii') === 'GIF87a' || data.subarray(0, 6).toString('ascii') === 'GIF89a');
  const webp = mimeType === 'image/webp' && data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
  if (!png && !jpeg && !gif && !webp) throw new Error('图片内容与声明的格式不匹配');
}

export class AttachmentStore {
  constructor(private readonly root = config.dataDirectory) {}

  create(sessionId: string, mimeType: string, data: Buffer): AttachmentMetadata {
    verifyImage(mimeType, data);
    const directory = sessionDirectory(this.root, sessionId);
    fs.mkdirSync(path.dirname(directory), { recursive: true, mode: 0o700 });
    const existing = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (existing?.isSymbolicLink()) throw new Error('附件目录不能为符号链接');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const metadata: AttachmentMetadata = { id, sessionId, mimeType, size: data.length, createdAt: new Date().toISOString() };
    const descriptor = fs.openSync(dataPath(directory, id), 'wx', 0o600);
    try {
      fs.writeFileSync(descriptor, data);
      fs.fsyncSync(descriptor);
    } finally {
      fs.closeSync(descriptor);
    }
    fs.writeFileSync(metadataPath(directory, id), JSON.stringify(metadata), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    return metadata;
  }

  get(sessionId: string, id: string): StoredImageAttachment {
    if (!validId(id)) throw new Error('附件 ID 无效');
    const directory = sessionDirectory(this.root, sessionId);
    const metadata = JSON.parse(fs.readFileSync(metadataPath(directory, id), 'utf8')) as AttachmentMetadata;
    if (metadata.id !== id || metadata.sessionId !== sessionId || !MIME_TYPES.has(metadata.mimeType)) throw new Error('附件记录无效');
    const data = fs.readFileSync(dataPath(directory, id));
    if (data.length !== metadata.size) throw new Error('附件内容不完整');
    return { ...metadata, data, filePath: dataPath(directory, id) };
  }

  resolve(sessionId: string, refs: ImageAttachmentRef[] | undefined): StoredImageAttachment[] {
    if (!refs?.length) return [];
    if (refs.length > MAX_IMAGES_PER_MESSAGE) throw new Error(`每条消息最多附加 ${MAX_IMAGES_PER_MESSAGE} 张图片`);
    const unique = new Set<string>();
    return refs.map(ref => {
      if (!ref || typeof ref.id !== 'string' || typeof ref.mimeType !== 'string' || unique.has(ref.id)) throw new Error('图片附件参数无效');
      unique.add(ref.id);
      const attachment = this.get(sessionId, ref.id);
      if (attachment.mimeType !== ref.mimeType) throw new Error('图片附件类型不匹配');
      return attachment;
    });
  }

  bindMessage(attachments: StoredImageAttachment[], messageId: string): void {
    for (const [order, attachment] of attachments.entries()) {
      const directory = sessionDirectory(this.root, attachment.sessionId);
      const { data: _data, filePath: _filePath, ...metadata } = attachment;
      metadata.messageId = messageId;
      metadata.order = order;
      fs.writeFileSync(metadataPath(directory, attachment.id), JSON.stringify(metadata), { encoding: 'utf8', mode: 0o600 });
    }
  }

  copyTo(sourceSessionId: string, targetSessionId: string): void {
    if (sourceSessionId === targetSessionId) throw new Error('不能复制到同一个会话');
    const sourceDirectory = sessionDirectory(this.root, sourceSessionId);
    const targetDirectory = sessionDirectory(this.root, targetSessionId);
    if (!fs.existsSync(sourceDirectory)) return;
    const target = fs.lstatSync(targetDirectory, { throwIfNoEntry: false });
    if (target?.isSymbolicLink()) throw new Error('附件目录不能为符号链接');
    fs.mkdirSync(targetDirectory, { recursive: true, mode: 0o700 });
    for (const entry of fs.readdirSync(sourceDirectory)) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -'.json'.length);
      const attachment = this.get(sourceSessionId, id);
      const { data: _data, filePath: _filePath, ...metadata } = attachment;
      metadata.sessionId = targetSessionId;
      fs.copyFileSync(dataPath(sourceDirectory, id), dataPath(targetDirectory, id), fs.constants.COPYFILE_EXCL);
      fs.writeFileSync(metadataPath(targetDirectory, id), JSON.stringify(metadata), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    }
  }

  decorateMessages(sessionId: string, messages: DisplayMessage[]): DisplayMessage[] {
    const directory = sessionDirectory(this.root, sessionId);
    let entries: string[];
    try { entries = fs.readdirSync(directory); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return messages;
      throw error;
    }
    const byMessage = new Map<string, AttachmentMetadata[]>();
    for (const entry of entries.filter(name => name.endsWith('.json'))) {
      try {
        const metadata = JSON.parse(fs.readFileSync(path.join(directory, entry), 'utf8')) as AttachmentMetadata;
        if (metadata.sessionId === sessionId && metadata.messageId) byMessage.set(metadata.messageId, [...(byMessage.get(metadata.messageId) || []), metadata]);
      } catch {
        // Ignore an incomplete upload record. The corresponding message remains readable.
      }
    }
    return messages.map(message => {
      const attachments = [...(byMessage.get(message.id) || [])].sort((first, second) => (first.order ?? Number.MAX_SAFE_INTEGER) - (second.order ?? Number.MAX_SAFE_INTEGER) || first.createdAt.localeCompare(second.createdAt));
      if (!attachments.length || message.blocks.some(block => block.kind === 'image')) return message;
      const images: ImageBlock[] = attachments.map(metadata => ({ id: `${message.id}:image:${metadata.id}`, kind: 'image', attachmentId: metadata.id, mimeType: metadata.mimeType }));
      return { ...message, blocks: [...message.blocks, ...images] };
    });
  }

  removeSession(sessionId: string): void {
    fs.rmSync(sessionDirectory(this.root, sessionId), { recursive: true, force: true });
  }
}

export const attachmentLimits = { maxSize: MAX_IMAGE_SIZE, maxPerMessage: MAX_IMAGES_PER_MESSAGE, mimeTypes: [...MIME_TYPES] };
