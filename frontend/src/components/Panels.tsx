import { useState } from 'react';
import type { Ev } from '../lib/api';
import { fit } from '../lib/geo';
import { clearHistory, loadRun, timeAgo, type SavedRun } from '../lib/history';
import { chunkKey, type StoreInfo } from '../lib/store';
import { sx } from '../lib/sx';
import { C, DOT, glass, ink, MONO, WIN, WIN_BAR } from '../lib/theme';

const ROUTE_LABEL: Record<string, string> = { cafe: 'searched the documents', smalltalk: 'small talk · no search', off_topic: 'off-topic · no search' };

function Close({ onClose, label }: { onClose: () => void; label: string }) {
  return (
    <button className="wk-ib" onClick={onClose} aria-label={label} style={sx('margin-left: auto; width: 30px; height: 30px')}>
      <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
        <path d="M6 6l12 12M18 6L6 18" />
      </svg>
    </button>
  );
}

/**
 * Browses the Qdrant collection: every stored chunk grouped by its document, and the
 * chunk text with its line range. Chunks used by the current run are marked.
 */
export function StoreBrowser({ store, usedKeys, onClose }: { store: StoreInfo; usedKeys: Set<string>; onClose: () => void }) {
  const docs = [...new Set(store.points.map((p) => p.source))];
  const [pick, setPick] = useState(() => store.points.find((p) => usedKeys.has(chunkKey(p.source, p.chunk_index)))?.id ?? store.points[0]?.id ?? 0);
  const cur = store.points.find((p) => p.id === pick) ?? store.points[0];
  return (
    <section role="dialog" aria-label="Qdrant collection" style={sx(fit(`position: absolute; left: 150px; top: 96px; width: 1266px; height: 690px; ${WIN} background: ${glass(90)}; z-index: 60; display: flex; flex-direction: column`))}>
      <div style={sx(WIN_BAR)}>
        <span>Qdrant Store · {store.collection}</span>
        <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>
          {store.points.length} points · {store.dims}-d vectors · {store.distance} · {docs.length} documents{store.source === 'demo' ? ' · rebuilt from the bundled documents' : ''}
        </span>
        <Close onClose={onClose} label="Close the Qdrant Store" />
      </div>
      <div style={sx('flex: 1; min-height: 0; display: flex')}>
        <div className="wk-scroll" style={sx(`width: 46%; overflow-y: auto; padding: 10px 12px; border-right: 1px solid ${ink(13)}`)}>
          {docs.map((d) => (
            <div key={d} style={sx('margin-bottom: 10px')}>
              <div style={sx(`display: flex; align-items: center; gap: 8px; padding: 4px 4px 6px; ${MONO} font-size: 12px; font-weight: 600`)}>
                <svg aria-hidden="true" width="16" height="14" viewBox="0 0 24 20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
                  <path d="M2 4.5A1.5 1.5 0 0 1 3.5 3H8l2 2h10.5A1.5 1.5 0 0 1 22 6.5v10a1.5 1.5 0 0 1-1.5 1.5h-17A1.5 1.5 0 0 1 2 16.5z" />
                </svg>
                {d}
                <span style={sx(`font-weight: 400; color: ${ink(60)}`)}>· {store.points.filter((p) => p.source === d).length} chunks</span>
              </div>
              {store.points
                .filter((p) => p.source === d)
                .map((p) => {
                  const used = usedKeys.has(chunkKey(p.source, p.chunk_index));
                  const on = p.id === cur?.id;
                  return (
                    <button
                      key={p.id}
                      className="wk-row"
                      onClick={() => setPick(p.id)}
                      style={sx(`width: 100%; height: 32px; margin-bottom: 4px; padding: 0 10px; border-radius: 9px; border: 1px solid ${on ? C.purple : ink(12)}; color: var(--ink); text-align: left; display: flex; align-items: center; gap: 8px; font-size: 12px; background: ${on ? 'var(--tint)' : glass(44)}`)}
                    >
                      <span style={sx(`${MONO} width: 28px; flex: none; color: ${ink(60)}`)}>#{p.id}</span>
                      <span style={sx('flex: 1; min-width: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis')}>{p.section}</span>
                      {used && <span style={sx('padding: 1px 7px; border-radius: 999px; font-size: 10px; font-weight: 700; background: var(--jade); color: #FFFFFF')}>used now</span>}
                      <span style={sx(`${MONO} font-size: 11px; color: ${ink(60)}`)}>L{p.from}–{p.to}</span>
                    </button>
                  );
                })}
            </div>
          ))}
        </div>
        {cur && (
          <div className="wk-scroll" style={sx('flex: 1; min-width: 0; overflow-y: auto; padding: 14px 18px; display: flex; flex-direction: column; gap: 10px')}>
            <div style={sx('display: flex; flex-wrap: wrap; gap: 6px; font-size: 11px')}>
              {[`point #${cur.id}`, cur.source, `chunk ${cur.chunk_index}`, `lines ${cur.from}–${cur.to}`, `${cur.chars} characters`].map((t) => (
                <span key={t} style={sx(`${MONO} padding: 3px 9px; border-radius: 999px; background: ${glass(64)}`)}>
                  {t}
                </span>
              ))}
            </div>
            <div style={sx(`font-size: 12px; color: ${ink(75)}`)}>Payload text (what the search matches and the LLM later reads):</div>
            <pre style={sx(`margin: 0; padding: 12px 14px; border-radius: 12px; background: ${glass(50)}; ${MONO} font-size: 12px; line-height: 1.55; white-space: pre-wrap`)}>{cur.content.trim()}</pre>
          </div>
        )}
      </div>
    </section>
  );
}

/** This browser's saved runs; Replay plays one back from its recorded events. */
export function HistoryPanel({ runs, onReplay, onClose }: { runs: SavedRun[]; onReplay: (q: string, events: Ev[]) => void; onClose: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  return (
    <section role="dialog" aria-label="Run history" style={sx(fit(`position: absolute; left: 150px; top: 96px; width: 640px; height: 690px; ${WIN} background: ${glass(90)}; z-index: 60; display: flex; flex-direction: column`))}>
      <div style={sx(WIN_BAR)}>
        <span>History · this browser</span>
        <span style={sx(`font-weight: 400; color: ${ink(70)}`)}>{runs.length} saved runs · the last 3 RAG turns are the router's and LLM's memory</span>
        <Close onClose={onClose} label="Close the history" />
      </div>
      <div className="wk-scroll" style={sx('flex: 1; min-height: 0; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 6px')}>
        {!runs.length && <div style={sx(`padding: 24px; text-align: center; font-size: 13px; color: ${ink(70)}`)}>No runs yet. Ask something and it is saved here.</div>}
        {runs.map((r) => (
          <div key={r.id} style={sx(`padding: 10px 12px; border-radius: 12px; background: ${glass(44)}; border: 1px solid ${ink(12)}; display: flex; flex-direction: column; gap: 5px`)}>
            <div style={sx('display: flex; align-items: center; gap: 8px; font-size: 11px')}>
              <span style={sx(`${MONO} padding: 1px 7px; border-radius: 999px; background: ${glass(70)}`)}>{r.screen}</span>
              {r.route && (
                <span style={sx('display: flex; align-items: center; gap: 5px')}>
                  <span style={sx(DOT(r.route === 'cafe' ? 'var(--jade)' : 'var(--warn)'))} />
                  {ROUTE_LABEL[r.route] ?? r.route}
                </span>
              )}
              <span style={sx(`margin-left: auto; color: ${ink(62)}`)}>{timeAgo(r.ts)}</span>
            </div>
            <div style={sx('font-size: 13px; font-weight: 600')}>{r.question}</div>
            {r.answer && <div style={sx(`font-size: 12px; color: ${ink(78)}; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden`)}>{r.answer.replace(/\*\*|`|^#+\s*/gm, '')}</div>}
            <div style={sx('display: flex; align-items: center; gap: 8px')}>
              <span style={sx(`${MONO} font-size: 11px; color: ${ink(62)}`)}>{r.sources.length ? r.sources.join(', ') : 'no documents opened'}</span>
              {r.screen === 'rag' && (
                <button
                  className="wk-row"
                  disabled={busy === r.id}
                  onClick={async () => {
                    setBusy(r.id);
                    const ev = await loadRun(r.id);
                    setBusy(null);
                    if (ev) onReplay(r.question, ev);
                  }}
                  style={sx(`margin-left: auto; height: 28px; padding: 0 12px; border-radius: 999px; border: 1px solid ${ink(16)}; background: var(--paper); color: var(--ink); font-size: 12px; font-weight: 600`)}
                >
                  {busy === r.id ? 'Loading…' : 'Replay'}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {runs.length > 0 && (
        <div style={sx(`padding: 10px 12px; border-top: 1px solid ${ink(13)}; display: flex`)}>
          <button className="wk-row" onClick={() => clearHistory()} style={sx(`margin-left: auto; height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid ${ink(16)}; background: transparent; color: var(--ink); font-size: 12px`)}>
            Forget this browser's history
          </button>
        </div>
      )}
    </section>
  );
}
