import { useEffect, useState } from 'react';
import { SESSION, type Ev } from './api';

export interface SavedRun {
  id: string;
  ts: number;
  screen: string;
  question: string;
  answer: string | null;
  route: string | null;
  sources: string[];
  ms: number | null;
}

/** This browser's past runs (newest first); refreshes whenever a run is saved. */
export function useHistory(enabled: boolean): { runs: SavedRun[]; reload: () => void } {
  const [runs, setRuns] = useState<SavedRun[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const on = () => setTick((t) => t + 1);
    window.addEventListener('wk-history', on);
    return () => window.removeEventListener('wk-history', on);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    fetch(`/api/history?session=${SESSION}&limit=100`)
      .then((r) => r.json())
      .then((j) => alive && Array.isArray(j.runs) && setRuns(j.runs))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [enabled, tick]);
  return { runs, reload: () => setTick((t) => t + 1) };
}

export async function loadRun(id: string): Promise<Ev[] | null> {
  try {
    const j = await (await fetch(`/api/history/${encodeURIComponent(id)}`)).json();
    return Array.isArray(j.events) ? (j.events as Ev[]) : null;
  } catch {
    return null;
  }
}

export async function clearHistory(): Promise<void> {
  try {
    await fetch(`/api/history?session=${SESSION}`, { method: 'DELETE' });
  } catch {
    /* offline */
  }
  window.dispatchEvent(new CustomEvent('wk-history'));
}

export function timeAgo(ts: number): string {
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(ts).toLocaleDateString();
}
