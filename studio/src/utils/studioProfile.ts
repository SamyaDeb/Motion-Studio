export function isMotionStudioProfile(): boolean {
  return typeof document !== 'undefined' && document.documentElement.dataset.studioProfile === 'motion';
}
