import type { ModelProfile, RunSelection, SessionSummary } from '../shared/types';

export type ComposerSelection = RunSelection & { sessionId: string | null };

export function activeRunSelection(selection: ComposerSelection, sessionId: string, profiles: ModelProfile[]): RunSelection {
  if (selection.sessionId !== sessionId) return {};
  return { profile: profiles.some(profile => profile.name === selection.profile) ? selection.profile : undefined, effort: selection.effort, permissionMode: selection.permissionMode, confirmFullAccess: selection.permissionMode === 'bypassPermissions' ? selection.confirmFullAccess : undefined };
}

export function composerSettings(session: SessionSummary, selection: ComposerSelection, profiles: ModelProfile[]) {
  const current = activeRunSelection(selection, session.id, profiles);
  const profile = current.profile ?? session.profile;
  return { profile, effort: profiles.find(entry => entry.name === profile)?.engine === 'antigravity' ? 'default' : current.effort ?? session.effort, permissionMode: session.scope === 'daily' ? 'default' as const : current.permissionMode === null ? session.defaultPermissionMode ?? session.permissionMode : current.permissionMode ?? session.permissionMode };
}
