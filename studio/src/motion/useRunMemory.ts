import { useCallback } from 'react';
import type { useToast } from '../hooks/useToast';
import { useI18n } from '../i18n/I18n';
import type { MemoryController } from './useMemory';

/** Runs one memory action and says in plain words how it went. Resolves false when nothing was saved. */
export function useRunMemory(memory: MemoryController, setBusy: (busy: boolean) => void, showToast: ReturnType<typeof useToast>['showToast']) {
  const { t } = useI18n();
  const { refresh } = memory;
  return useCallback(async (work: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try { await work(); if (done) showToast(t(done), 'info'); return true; } catch (error) {
      const { code, details } = error as { code?: string; details?: { problem?: string } };
      showToast(t(details?.problem === 'DUPLICATE' ? 'This sentence is already saved.' : code === 'QUOTA_EXCEEDED' ? 'There is no room for another sentence. Forget one first.' : 'That did not work. Try again.'), 'error');
      await refresh().catch(() => {});
      return false;
    } finally { setBusy(false); }
  }, [refresh, setBusy, showToast, t]);
}
