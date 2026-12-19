import type { FilmRoute, RunGuide } from './film-route.ts';

/** Contract between the local agent bridge and Studio. Starting or approving a run is never an MCP tool. */
export const AGENT_RUN_STATES = [
  'queued', 'running', 'awaiting_approval', 'validating', 'unsaved', 'succeeded', 'failed', 'cancelled', 'interrupted',
] as const;
export type AgentRunState = (typeof AGENT_RUN_STATES)[number];
export const ACTIVE_AGENT_RUN_STATES = ['queued', 'running', 'awaiting_approval', 'validating'] as const;

const TRANSITIONS: Readonly<Record<AgentRunState, readonly AgentRunState[]>> = {
  queued: ['running', 'failed', 'cancelled', 'interrupted'],
  running: ['awaiting_approval', 'validating', 'unsaved', 'failed', 'cancelled', 'interrupted'],
  awaiting_approval: ['running', 'unsaved', 'failed', 'cancelled', 'interrupted'],
  validating: ['unsaved', 'succeeded', 'failed', 'cancelled', 'interrupted'],
  // Codex has ended, but its film waits for the person. Saving goes through validation like any other film.
  unsaved: ['validating', 'succeeded', 'failed'],
  succeeded: [], failed: [], cancelled: [], interrupted: [],
};

export function canTransitionAgentRun(from: AgentRunState, to: AgentRunState): boolean {
  return TRANSITIONS[from].includes(to);
}

/** Codex, or the server on its behalf, is working on the project. */
export function isActiveAgentRun(state: AgentRunState): boolean {
  return (ACTIVE_AGENT_RUN_STATES as readonly AgentRunState[]).includes(state);
}

/** Nothing can change this run any more. An unsaved film can still be saved or discarded. */
export function isFinalAgentRun(state: AgentRunState): boolean {
  return TRANSITIONS[state].length === 0;
}

export const AGENT_RUN_ERRORS = [
  'NOT_INSTALLED', 'SIGN_IN_REQUIRED', 'USAGE_LIMIT', 'UNSAFE_SETTINGS', 'AGENT_STOPPED', 'TIMED_OUT',
  'SAVE_DENIED', 'SAVE_TIMED_OUT', 'CONNECTION_LOST', 'NO_CHANGES', 'PROJECT_CHANGED', 'INVALID_RESULT', 'SERVER_ERROR',
] as const;
export type AgentRunError = (typeof AGENT_RUN_ERRORS)[number];

/** `off` is the user's choice; every other value except `used` explains why memory did not contribute. */
/** `partial`: some sentences were still being learned when the run started. `not_ready`: all of them were.
 * `saved_copy`: the hosted service did not answer, so the learned sentences in the local store were given as they are. */
export type AgentMemoryStatus = 'pending' | 'off' | 'no_key' | 'empty' | 'unavailable' | 'not_ready' | 'partial' | 'saved_copy' | 'used';
/** Text a run was given from memory, and the saved sentence it came from. */
export interface RecalledPreference { preferenceId: string; text: string }
/** What happened to the project after a run that did not succeed. */
export type AgentRunRollback = 'not_needed' | 'restored' | 'kept_newer_changes' | 'failed';
export type AgentActivity = 'starting' | 'thinking' | 'reading_guide' | 'reading_project' | 'saving' | 'checking_frames' | 'working';
/** `denied` is only ever the person's own answer. `disconnected`: Codex went away before there was one. */
export type AgentApprovalOutcome = 'allowed' | 'denied' | 'timed_out' | 'disconnected' | 'cancelled';

export interface AgentApprovalRequest {
  id: string;
  /** Codex may only ask to save: commands, file patches and wider permissions are refused by the server. */
  kind: 'save';
  summary: string | null;
  files: string[];
  fileCount: number;
  expiresAt: string;
  /** A second save, after Codex looked at frames of the film it had just saved. */
  repair?: true;
}

/** A film Codex finished but that is not in the project, because nobody answered or something stopped. */
export interface UnsavedFilm {
  /** `repair`: an earlier film of this run is saved, and this is a newer version of it. */
  kind: 'film' | 'repair';
  summary: string | null;
  files: string[];
  fileCount: number;
}

export type FrameSubject = 'opening' | 'logo' | 'text' | 'ending' | 'between';
export interface FilmFrame {
  timeSec: number;
  shows: FrameSubject;
  key: string;
  /** Measured: the whole frame is one flat color. That can be intended. */
  flat: boolean;
}
/** `worse`: the repaired film would not play or export. After everything but `saved` the first film is kept. */
export type FilmRepair = 'not_needed' | 'saved' | 'denied' | 'unanswered' | 'failed' | 'worse';
export interface FilmCheck {
  /** `partial`: some frames could not be rendered. `not_run`: nobody looked. */
  status: 'checked' | 'partial' | 'not_run';
  /** Why the check did not run, unless frames could not be rendered. */
  reason?: 'usage_limit';
  /** The film was saved after Codex had ended, so Codex never saw these frames. */
  savedLater?: true;
  /** The saved version the first frames show. */
  versionId?: string;
  frames: FilmFrame[];
  /** Null until it is known, or when Codex was not shown the frames. */
  repair: FilmRepair | null;
  /** The same look at the film after a repair was saved. */
  after: FilmFrame[];
  /** Fonts the film asks for that come neither with the project nor with the engine. Left out when there are none. */
  missingFonts?: string[];
}

export type AgentRunEventBody =
  | { type: 'state'; state: AgentRunState; error?: AgentRunError; rollback?: AgentRunRollback }
  | { type: 'activity'; activity: AgentActivity; failed?: boolean }
  | { type: 'message'; text: string }
  | { type: 'memory'; status: AgentMemoryStatus }
  | { type: 'check'; status: FilmCheck['status'] }
  | { type: 'approval_requested'; approval: AgentApprovalRequest }
  | { type: 'approval_resolved'; approvalId: string; outcome: AgentApprovalOutcome }
  | { type: 'cancel_requested' };
export type AgentRunEvent = AgentRunEventBody & { seq: number; at: string };

export const MAX_CHANGE_LENGTH = 2_000;

/** What the person had selected in the editor when they asked for a change. Only where it is: the server reads the rest itself. */
export interface FilmSelectionRef {
  /** The composition file the element is written in. */
  file: string;
  /** Its `data-hf-id`, or its `id` when it has none. */
  elementId: string;
  timeSec: number;
}
/** The same element as the server found it in the version the run started from. */
export interface FilmSelection extends FilmSelectionRef { tag: string; text: string | null }
export const MAX_SELECTED_TEXT = 300;

/** What is sent to the agent for one turn. */
export type AgentInputItem = { type: 'text'; text: string } | { type: 'image'; url: string };

export interface AgentRunView {
  id: string;
  projectId: string;
  /** The approved brief it was built from. Null only for runs older than briefs. */
  briefRevision: number | null;
  prompt: string;
  /** The person's correction, when this run changed a finished film. Null when it made the film. */
  change: string | null;
  /** The element the correction is about. Null when it is about the whole film. */
  selection: FilmSelection | null;
  /** Which guidance it used. Null only for runs older than routing. */
  route: FilmRoute | null;
  guides: RunGuide[];
  /** Exactly what this run was given from memory, without anything forgotten since. */
  recalled: RecalledPreference[];
  /** The version this run started from, so the person can go back to it. */
  baseVersionId: string;
  check: FilmCheck | null;
  state: AgentRunState;
  memory: AgentMemoryStatus;
  error: AgentRunError | null;
  rollback: AgentRunRollback | null;
  resultVersionId: string | null;
  /** Set only in the state `unsaved`. */
  unsaved: UnsavedFilm | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AgentBridgeStatus {
  enabled: boolean;
  /** Null when the bridge is off or Codex can be used now. */
  problem: 'NOT_INSTALLED' | 'SIGN_IN_REQUIRED' | 'UNAVAILABLE' | null;
  version: string | null;
  memoryAvailable: boolean;
  /** Whether this server may read a public website into a brief. */
  websiteCapture: boolean;
  /** Links to pages with a video work, not only links to files. */
  videoPages: boolean;
}

/**
 * The authoring guide mentions a bundled `assets/gsap.min.js`, but projects created in the app do not contain it.
 * The preview hides that and the export fails, so both agents are told what to load.
 */
export const FILM_SCRIPT_RULE = 'This project has no assets/gsap.min.js, whatever the guide says. Load GSAP with '
  + '<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script> and reference no other script files.';
/** The engine stretches an image to the full frame height when it measures it before the file has loaded. */
export const FILM_IMAGE_RULE = 'Give every image a width and a height in pixels in its CSS, never "auto", and keep its proportions.';
export const FILM_LAYOUT_RULE = 'Put every text directly inside the root as its own timed clip, without wrapper elements, so each one can be edited on the timeline. '
  + FILM_IMAGE_RULE;
