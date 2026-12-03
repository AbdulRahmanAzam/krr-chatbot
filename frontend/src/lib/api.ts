import { useEffect, useState } from 'react';

/** One event from the Rust server (src/live.rs), or from a recorded demo run. */
export type Ev = { type: string; [key: string]: any };

export type Screen = 'rag' | 'llm' | 'mcp' | 'react';

export interface Health {
  ok: boolean;
  qdrant: boolean;
  collections: string[];
  gemini_key: boolean;
  groq_key: boolean;
  embed_model: string;
  llm_model: string;
  collection: string;
}

export interface Backend {
  checked: boolean;
  health: Health | null; // null: the Rust server did not answer
}

/** Polls /api/health so the page notices when the server starts or stops. */
export function useBackend(): Backend {
  const [state, setState] = useState<Backend>({ checked: false, health: null });
  useEffect(() => {
    let alive = true;
    const check = async () => {
      let health: Health | null = null;
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 2500);
        const r = await fetch('/api/health', { signal: ctl.signal });
        clearTimeout(t);
        const j = r.ok && (r.headers.get('content-type') ?? '').includes('json') ? await r.json() : null;
        health = j && j.ok ? (j as Health) : null;
      } catch {
        health = null;
      }
      if (alive) setState((s) => (s.checked && JSON.stringify(s.health) === JSON.stringify(health) ? s : { checked: true, health }));
    };
    check();
    const id = setInterval(check, 15000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);
  return state;
}

/** Why a screen cannot run live, or null when it can. */
export function liveBlocker(screen: Screen, b: Backend): string | null {
  if (!b.health) return 'Rust server not running (cargo run --bin server)';
  if (!b.health.qdrant) return 'Qdrant is not reachable (docker compose up -d)';
  if (!b.health.collections.includes('cafe_chunked')) return 'Collection cafe_chunked is missing (run part-a once)';
  if (screen === 'mcp') return null; // list_sources / get_document work without API keys
  const missing = [!b.health.gemini_key && 'GEMINI_API_KEY', !b.health.groq_key && 'GROQ_API_KEY'].filter(Boolean);
  return missing.length ? `${missing.join(' and ')} not set in .env` : null;
}

export interface Run {
  question: string;
  events: Ev[];
  status: 'idle' | 'streaming' | 'done';
  source: 'live' | 'demo';
  /** Set when a live run failed and the screen fell back to the demo replay. */
  liveError?: string;
}

// Finished live runs, so looping the animation does not call the APIs again.
const liveCache = new Map<string, Ev[]>();

/**
 * Streams one run: live from the Rust server, or a recorded demo run replayed with the
 * same event format. A failed live run falls back to the demo with the reason kept.
 * With no question the screen is idle; `ask` restarts the run when the same question is asked again.
 */
/** One id per browser, sent with every run so the server can keep this visitor's history. */
export const SESSION: string = (() => {
  try {
    const k = 'wk-session';
    const v = localStorage.getItem(k) ?? `s-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    localStorage.setItem(k, v);
    return v;
  } catch {
    return `s-${Date.now().toString(36)}`;
  }
})();

export function useRun(screen: Screen, question: string | null, live: boolean | null, demo: (q: string) => Ev[], ask = 0, saved?: Ev[] | null): Run {
  const [run, setRun] = useState<Run>({ question: question ?? '', events: [], status: 'idle', source: 'demo' });

  useEffect(() => {
    if (question === null) {
      setRun({ question: '', events: [], status: 'idle', source: live ? 'live' : 'demo' });
      return; // nothing asked yet: the screen waits
    }
    let cancelled = false;
    const timers: number[] = [];

    const replay = (events: Ev[], source: Run['source'], liveError?: string) => {
      setRun({ question, events: [], status: 'streaming', source, liveError });
      events.forEach((e, i) =>
        timers.push(
          window.setTimeout(() => {
            if (cancelled) return;
            setRun((r) => ({ ...r, events: [...r.events, e], status: i === events.length - 1 ? 'done' : 'streaming' }));
          }, 120 + i * 160),
        ),
      );
      if (!events.length) setRun((r) => ({ ...r, status: 'done' }));
    };

    if (saved) {
      // A run from the history file: replay its recorded events, no API calls.
      replay(saved, 'live');
      return () => {
        cancelled = true;
        timers.forEach(clearTimeout);
      };
    }
    if (live === null) return; // still checking the backend
    if (!live) {
      replay(demo(question), 'demo');
      return () => {
        cancelled = true;
        timers.forEach(clearTimeout);
      };
    }

    const key = `${screen}|${question}`;
    const cached = screen === 'rag' ? undefined : liveCache.get(key); // rag answers depend on the conversation so far
    if (cached) {
      setRun({ question, events: cached, status: 'done', source: 'live' });
      return;
    }

    setRun({ question, events: [], status: 'streaming', source: 'live' });
    const es = new EventSource(`/api/${screen}?q=${encodeURIComponent(question)}&session=${SESSION}`);
    const got: Ev[] = [];
    let failed: string | undefined;
    es.onmessage = (m) => {
      if (cancelled) return;
      const ev = JSON.parse(m.data) as Ev;
      if (ev.type === 'saved') {
        window.dispatchEvent(new CustomEvent('wk-history'));
        return;
      }
      if (ev.type === 'error') {
        const msg = String(ev.message);
        const inner = msg.match(/"message":\s*"([^"]+)"/)?.[1];
        failed = `${ev.stage}: ${inner ?? msg.split('\n')[0]}`;
        return;
      }
      got.push(ev);
      setRun((r) => ({ ...r, events: [...got] }));
    };
    es.addEventListener('end', () => {
      es.close();
      if (cancelled) return;
      if (failed) replay(demo(question), 'demo', failed);
      else {
        liveCache.set(key, [...got]);
        setRun((r) => ({ ...r, status: 'done' }));
      }
    });
    es.onerror = () => {
      es.close();
      if (!cancelled) replay(demo(question), 'demo', failed ?? 'lost the connection to the Rust server');
    };
    return () => {
      cancelled = true;
      es.close();
      timers.forEach(clearTimeout);
    };
    // demo is a pure lookup; re-running on its identity would restart the stream
  }, [screen, question, live, ask, saved]);

  return run;
}

export const first = (events: Ev[], type: string) => events.find((e) => e.type === type);
