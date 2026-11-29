import { describe, expect, it } from 'vitest';
import { draftSession, draftSessionId, isLocalDraft, visibleConversation } from '../conversationDraft';

const project = { id: 'project', name: '项目', path: '/workspace/project', pinned: false };

describe('unsubmitted conversations', () => {
  it('uses a stable draft per project or daily space without confusing real session IDs', () => {
    expect(draftSessionId(project.id)).toBe(draftSession(project).id);
    expect(draftSessionId(null)).toBe(draftSession(null).id);
    expect(draftSession(project).id).not.toBe(draftSession(null).id);
    expect(isLocalDraft(draftSessionId(project.id))).toBe(true);
    expect(isLocalDraft('real-session')).toBe(false);
    expect(isLocalDraft(null)).toBe(false);
  });
  it('uses fresh defaults without giving a draft any transcript or persistent preferences', () => {
    expect(draftSession(project, { profile: 'model', effort: 'high', permissionMode: 'plan' })).toMatchObject({ projectId: 'project', profile: 'model', effort: 'high', permissionMode: 'plan', title: '新会话' });
    expect(draftSession(null)).toMatchObject({ scope: 'daily', projectId: null, permissionMode: 'default' });
  });
  it('hides only explicitly empty legacy records, never drafts, pins, transcripts or active work', () => {
    const session = { ...draftSession(project), isEmpty: true };
    expect(visibleConversation(session)).toBe(false);
    expect(visibleConversation(session, ' \n ')).toBe(false);
    expect(visibleConversation(session, 'unfinished message')).toBe(true);
    expect(visibleConversation(session, undefined, true)).toBe(true);
    expect(visibleConversation({ ...session, pinned: true })).toBe(true);
    expect(visibleConversation({ ...session, hasTranscript: true })).toBe(true);
    expect(visibleConversation({ ...session, isEmpty: false })).toBe(true);
    expect(visibleConversation({ ...session, isEmpty: undefined })).toBe(true);
  });
});
