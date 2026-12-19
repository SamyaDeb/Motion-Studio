import type { AgentMemoryStatus, RecalledPreference } from './agent-runs.ts';
import type { FilmRoute } from './film-route.ts';
import { isPlainText } from './creative-brief.ts';

export const MAX_MEMORY_SENTENCE = 300;
export const MAX_PREFERENCES = 50;
export const MAX_FILM_DECISIONS = 30;

/** `learned` is the only state a later film can use. */
export type PreferenceStatus = 'saving' | 'learning' | 'learned' | 'failed';
export type PreferenceProblem = 'UNREACHABLE' | 'LIMIT_REACHED' | 'NOT_LEARNED';

/** One sentence the person confirmed for all future films. */
export interface PreferenceView {
  id: string;
  text: string;
  status: PreferenceStatus;
  problem: PreferenceProblem | null;
  /** The film it was saved from. Null once that project is gone. */
  film: { projectId: string; title: string } | null;
}
/** One sentence the person confirmed for a single film. It never leaves this app's own project store. */
export interface FilmDecisionView { id: string; text: string; film: { projectId: string; title: string } }
export interface MemoryView {
  /** False when no memory key is set up on this computer. */
  available: boolean;
  enabled: boolean;
  /** When the person agreed to use the hosted service. Null until then. */
  agreedAt: string | null;
  preferences: PreferenceView[];
  decisions: FilmDecisionView[];
  /** Forgotten here, but the hosted service has not confirmed the deletion yet. */
  removing: number;
}
/** The text for another agent, built by the server from the same parts as a Codex run. */
export interface HandoffView { text: string; route: FilmRoute; memory: AgentMemoryStatus; recalled: RecalledPreference[] }

/** Exactly what will be saved: one line of plain text, or null when it cannot be used. */
export function memorySentence(value: unknown): string | null {
  if (typeof value !== 'string' || !isPlainText(value)) return null;
  const text = value.replace(/\s+/g, ' ').trim();
  return text && text.length <= MAX_MEMORY_SENTENCE ? text : null;
}
