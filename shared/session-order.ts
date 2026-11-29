import type { SessionMetadata } from './types.js';

export const compareSessions = (first: SessionMetadata, second: SessionMetadata): number =>
  Number(Boolean(second.pinned)) - Number(Boolean(first.pinned)) || second.updatedAt.localeCompare(first.updatedAt) || first.id.localeCompare(second.id);
