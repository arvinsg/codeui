import { describe, expect, it } from 'vitest';
import { activeRunSelection, composerSettings } from '../runSelection';
import type { SessionSummary } from '../../shared/types';

const profiles = [{ name: 'default', environment: [] }, { name: 'temporary', environment: [] }];
const session: SessionSummary = { id: 'first', projectId: 'project', title: '会话', pinned: false, createdAt: '', updatedAt: '', profile: 'default', effort: 'medium', permissionMode: 'plan' };

describe('transient composer selection', () => {
  it('uses defaults initially and never carries a selection to another conversation', () => {
    expect(composerSettings(session, { sessionId: null }, profiles)).toEqual({ profile: 'default', effort: 'medium', permissionMode: 'plan' });
    expect(activeRunSelection({ sessionId: 'other', profile: 'temporary', effort: 'high', permissionMode: 'bypassPermissions', confirmFullAccess: true }, session.id, profiles)).toEqual({});
  });
  it('lets defaults change independently of explicit temporary choices', () => {
    expect(composerSettings(session, { sessionId: session.id, profile: 'temporary', effort: 'high' }, profiles)).toEqual({ profile: 'temporary', effort: 'high', permissionMode: 'plan' });
    expect(composerSettings({ ...session, effort: 'low' }, { sessionId: session.id, profile: 'temporary' }, profiles)).toEqual({ profile: 'temporary', effort: 'low', permissionMode: 'plan' });
  });
  it('drops a removed model and uses the current default without remembering it', () => {
    expect(composerSettings(session, { sessionId: session.id, profile: 'removed' }, profiles)).toEqual({ profile: 'default', effort: 'medium', permissionMode: 'plan' });
    expect(activeRunSelection({ sessionId: session.id, profile: 'removed' }, session.id, profiles).profile).toBeUndefined();
  });
  it('keeps explicit temporary permissions when models or defaults change and clears consent on downgrade', () => {
    const selection = { sessionId: session.id, profile: 'removed', permissionMode: 'bypassPermissions' as const, confirmFullAccess: true };
    expect(composerSettings(session, selection, profiles)).toMatchObject({ profile: 'default', permissionMode: 'bypassPermissions' });
    expect(activeRunSelection(selection, session.id, profiles)).toMatchObject({ permissionMode: 'bypassPermissions', confirmFullAccess: true });
    expect(activeRunSelection({ ...selection, permissionMode: 'default' }, session.id, profiles).confirmFullAccess).toBeUndefined();
    expect(composerSettings({ ...session, scope: 'daily', projectId: null }, selection, profiles).permissionMode).toBe('default');
  });
});
