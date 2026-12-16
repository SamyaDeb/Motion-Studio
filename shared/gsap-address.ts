/** Public addresses of any GSAP 3 release file: jsDelivr, unpkg and cdnjs. */
const GSAP_3_FILE = /(?:https?:)?\/\/(?:(?:cdn\.jsdelivr\.net\/npm|unpkg\.com)\/gsap(?:@[\^~]?3(?:\.[\w-]+)*)?\/(?:dist\/)?|cdnjs\.cloudflare\.com\/ajax\/libs\/gsap\/3(?:\.[\w-]+)*\/)([A-Za-z0-9]+(?:\.min)?\.js)/g;
const HAS_LOCAL = (base: string) => `${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`;

/**
 * Point every GSAP 3 address in a film's text at the copy that comes with this app, so the film also works offline.
 * The bundled release replaces other 3.x releases; a checksum written for the original file would then refuse to load.
 */
export function localizeGsap(text: string, base: string): string {
  if (!/gsap/i.test(text)) return text;
  const out = text.replace(GSAP_3_FILE, (_match, file: string) => base + file);
  if (out === text) return text;
  return out.replace(new RegExp(`<script\\b[^>]*${HAS_LOCAL(base)}[^>]*>`, 'gi'), tag => tag.replace(/\s(?:integrity|crossorigin)(?:=(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, ''));
}
