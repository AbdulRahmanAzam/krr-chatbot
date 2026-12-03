import type { Status, Theme } from '../components/Chrome';
import { liveBlocker, type Backend, type Run, type Screen } from './api';

export interface ScreenProps {
  theme: Theme;
  setTheme: (t: Theme) => void;
  backend: Backend;
}

/** null while the backend check is still running. */
export function liveFor(screen: Screen, backend: Backend): { live: boolean | null; blocker: string | null } {
  if (!backend.checked) return { live: null, blocker: null };
  const blocker = liveBlocker(screen, backend);
  return { live: blocker === null, blocker };
}

/** The header pill: shown only when the page is not running live (connecting, or demo replay). */
export function statusFor(run: Run, live: boolean | null, blocker: string | null): Status {
  if (live === null) return { tone: 'checking', label: 'Connecting…', detail: 'Checking for the Rust server' };
  if (run.source === 'live' || (live && run.status === 'idle')) return { tone: 'live', label: 'Live', detail: '' };
  const why = run.liveError ? `Live run failed (${run.liveError})` : (blocker ?? 'Recorded run');
  return { tone: 'demo', label: 'Demo replay', detail: why };
}

/** Header caption while a screen waits for a question. */
export const IDLE_CAPTION = 'Type a question below and press Enter to watch the workflow run';

/** The `?q=` link parameter (trimmed, at most 500 characters), or null. */
export function linkQuestion(): string | null {
  const q = new URLSearchParams(window.location.search).get('q')?.trim();
  return q ? q.slice(0, 500) : null;
}

/** For tabs with a question list: a `?q=` that matches a listed question selects it,
 *  anything else is asked as the user's own question. */
export function linkPick(texts: string[]): { idx: number; custom?: string } | null {
  const q = linkQuestion();
  if (!q) return null;
  const i = texts.indexOf(q);
  return i >= 0 ? { idx: i } : { idx: 0, custom: q };
}
