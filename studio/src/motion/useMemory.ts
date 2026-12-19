import { useCallback, useEffect, useState } from 'react';
import type { MemoryView } from '../../../shared/memory';
import { motionApi } from './useWorkspace';

const BASE = '/memory';

/** What is remembered, as the server has it. Every change answers with the new state. */
export function useMemory(enabled: boolean) {
  const [view, setView] = useState<MemoryView | null>(null);
  const send = useCallback(async (method: string, path = '', body?: unknown) => {
    setView(await motionApi<MemoryView>(BASE + path, method === 'GET' ? undefined
      : { method, ...(body !== undefined && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) }));
  }, []);
  const refresh = useCallback(() => send('GET'), [send]);
  useEffect(() => { if (enabled) void refresh().catch(() => {}); }, [enabled, refresh]);

  // Saving and deleting go on at the service after it answered.
  const working = Boolean(view && (view.removing > 0 || view.preferences.some(item => item.status === 'saving' || item.status === 'learning')));
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => { if (document.visibilityState !== 'hidden') void refresh().catch(() => {}); }, 1_500);
    return () => clearInterval(timer);
  }, [refresh, working]);

  return {
    view, refresh,
    turnOn: useCallback(() => send('PUT', '/settings', { enabled: true, agreed: true }), [send]),
    turnOff: useCallback(() => send('PUT', '/settings', { enabled: false }), [send]),
    remember: useCallback((projectId: string, text: string) => send('POST', '/preferences', { projectId, text }), [send]),
    decide: useCallback((projectId: string, text: string) => send('POST', '/decisions', { projectId, text }), [send]),
    correct: useCallback((id: string, text: string) => send('PUT', `/preferences/${encodeURIComponent(id)}`, { text }), [send]),
    retry: useCallback((id: string) => send('POST', `/preferences/${encodeURIComponent(id)}/retry`, {}), [send]),
    forget: useCallback((id: string) => send('DELETE', `/preferences/${encodeURIComponent(id)}`), [send]),
    forgetAll: useCallback(() => send('DELETE', '/preferences'), [send]),
    undecide: useCallback((id: string) => send('DELETE', `/decisions/${encodeURIComponent(id)}`), [send]),
  };
}
export type MemoryController = ReturnType<typeof useMemory>;
