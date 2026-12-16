import { isNotFoundSpaPath } from '../../../shared/spa-routes';
import { readWorkspacePage, workspacePageHref, type SettingsSection } from '../motion/workspacePageRouting';
import { resolveLegacyQueryRedirect } from './LegacyQueryRedirect';

const localSettings = new Set<SettingsSection>(['account', 'general', 'appearance', 'privacy', 'help', 'about', 'mcp']);
const localSurfaces = new Set(['motion', 'templates', 'editor', 'settings', 'assets', 'skills', 'mcp-setup']);
const base = 'http://workspace.local';

export function isMotionStudioSettingsSection(section: SettingsSection): boolean {
  return localSettings.has(section);
}

export function resolveMotionStudioRedirect(pathname: string, search: string, hash: string): string | null {
  const current = pathname + search + hash;
  if (isNotFoundSpaPath(pathname, search, hash)) return null;

  const canonical = resolveLegacyQueryRedirect(pathname, search, hash) ?? current;
  const url = new URL(canonical, base);
  const page = readWorkspacePage(url.search, url.hash, url.pathname);
  const surface = url.pathname.split('/')[1];
  const embeddedOverlay = !surface && (page.templates || url.searchParams.get('hostChrome') === '1');

  if (page.creators || page.templateCollection === 'black-friday') {
    for (const key of ['view', 'creator', 'collection', 'skill']) url.searchParams.delete(key);
  }

  let target = url.pathname + url.search + url.hash;
  if (surface === 'settings' && page.settings && !isMotionStudioSettingsSection(page.settings)) {
    target = workspacePageHref(url.href, { settings: 'general', community: null, medium: null });
  } else if (!localSurfaces.has(surface) && !embeddedOverlay) {
    target = workspacePageHref(url.href, { motion: true, community: null, medium: null });
  }
  return target === current ? null : target;
}
