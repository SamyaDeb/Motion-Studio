import { create } from 'zustand';

interface EditLock { projectId: string; reason: string }
const useStore = create<{ lock: EditLock | null }>(() => ({ lock: null }));

/**
 * Someone else is working on this project, so this window only plays and selects until they are done.
 * This keeps the person from making edits that would end the other work. The server still decides every save by version.
 */
export function setEditLock(projectId: string, reason: string | null): void {
  const { lock } = useStore.getState();
  if (reason === null ? lock?.projectId !== projectId : lock?.projectId === projectId && lock.reason === reason) return;
  useStore.setState({ lock: reason === null ? null : { projectId, reason } });
}

/** Why this project cannot be edited now, as a source string for `t`. Null when it can. */
export const useEditLock = (projectId: string | null): string | null =>
  useStore(state => state.lock && state.lock.projectId === projectId ? state.lock.reason : null);
