import type { BrowserWindow } from 'electron';

/**
 * Electron's close() runs the actual beforeunload handler. Only move to
 * another partition (or start an irreversible restart) after closed, never
 * after merely requesting close. The main window's unload listener runs first
 * and calls preventDefault only when the user explicitly allows the unload.
 */
export function closeGuardedWindow(win: BrowserWindow): Promise<boolean> {
  if (win.isDestroyed()) return Promise.resolve(true);
  return new Promise(resolve => {
    const contents = win.webContents;
    function finish(closed: boolean) {
      win.removeListener('closed', onClosed);
      if (!contents.isDestroyed()) contents.removeListener('will-prevent-unload', onVeto);
      resolve(closed);
    }
    function onClosed() {
      finish(true);
    }
    function onVeto(event: Electron.Event) {
      if (!event.defaultPrevented) finish(false);
    }
    win.once('closed', onClosed);
    contents.on('will-prevent-unload', onVeto);
    win.close();
  });
}

/**
 * Keep the transition lock only until its old document has closed and the new
 * window (if any) exists. Network loading is not part of window replacement.
 * Recovery is only needed for an unfinished transition, never for a user
 * closing the newly created window during its load.
 */
export async function runGuardedWindowTransition<T>(
  win: BrowserWindow | null,
  releaseLock: () => void,
  recoverWindow: () => void,
  action: (windowReplaced: () => void) => Promise<T>,
  canceled: T,
): Promise<T> {
  let replacing = true;
  const complete = () => {
    if (!replacing) return;
    replacing = false;
    releaseLock();
  };
  try {
    if (win && !(await closeGuardedWindow(win))) return canceled;
    return await action(complete);
  } finally {
    if (replacing) {
      complete();
      recoverWindow();
    }
  }
}
