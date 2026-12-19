export type ProgramClientKind = 'MCP' | 'CLI' | 'Skill';

/** UA declares the software family, never an authenticated identity. */
export function programUserAgent(kind: ProgramClientKind, version: string, compatibility?: string): string {
  const match = /^(\d+)\.(\d+)(?:\.\d+)?(?:[-+].*)?$/.exec(version);
  if (!match) throw new Error('Program client version must have major and minor components');
  const marker = `OpenDesign-${kind}/${match[1]}.${match[2]}`;
  return compatibility ? `${marker} ${compatibility}` : marker;
}
