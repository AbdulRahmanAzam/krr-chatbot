import { useEffect, useRef, useState } from 'react';

export const STEP_MS = 2900; // the design canvas' "normal" speed

/**
 * Walks through a screen's steps on a timer, like the design canvas did, but only enters
 * a step once the data it shows has arrived. When the last step has been shown and the
 * run is finished, calls onEnd (loop, or move to the next question).
 */
export function useStepper(opts: {
  count: number;
  ready: (step: number) => boolean;
  finished: boolean;
  dwell: (step: number) => number; // how long to stay on a step
  onEnd: () => void;
  resetKey: string;
}): number {
  const { count, ready, finished, resetKey } = opts;
  const [st, setSt] = useState({ key: resetKey, step: 0, at: performance.now() });
  const onEnd = useRef(opts.onEnd);
  onEnd.current = opts.onEnd;

  let step = st.step;
  if (st.key !== resetKey) {
    step = 0;
    setSt({ key: resetKey, step: 0, at: performance.now() });
  }
  const nextReady = st.key === resetKey && step + 1 < count && ready(step + 1);
  const atEnd = st.key === resetKey && step >= count - 1 && finished;

  const dwell = opts.dwell(step);
  useEffect(() => {
    if (!nextReady && !atEnd) return;
    const wait = Math.max(0, dwell - (performance.now() - st.at));
    const t = window.setTimeout(() => {
      if (nextReady) setSt({ key: resetKey, step: step + 1, at: performance.now() });
      else onEnd.current();
    }, wait);
    return () => clearTimeout(t);
  }, [nextReady, atEnd, step, resetKey, dwell, st.at]);

  return step;
}

/** Reveals text a few characters at a time while `active`. */
export function useTyped(text: string, active: boolean, perTick = 6, ms = 30): string {
  const [n, setN] = useState(0);
  useEffect(() => {
    setN(0);
    if (!active) return;
    const id = window.setInterval(() => setN((v) => (v >= text.length ? v : v + perTick)), ms);
    return () => clearInterval(id);
  }, [text, active, perTick, ms]);
  return active ? text.slice(0, n) : '';
}

/** Alternates the cursor pulse animation name so it restarts on every step change. */
export function usePulse(key: string): string {
  const ref = useRef({ key: '', flip: false });
  if (ref.current.key !== key) ref.current = { key, flip: !ref.current.flip };
  return ref.current.flip ? 'kpA' : 'kpB';
}
