import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { CAFE_SVG } from './cafeSvg';
import { sx } from '../lib/sx';
import { DOT, glass, ink, MONO } from '../lib/theme';
import { fit, gx } from '../lib/geo';

export type Theme = 'celadon' | 'oolong';
export type Tab = 'rag' | 'mcp' | 'llm' | 'react';

const TABS: [Tab, string, string][] = [
  ['rag', 'A', 'RAG flow'],
  ['mcp', 'B', 'MCP server'],
  ['llm', 'C', 'LLM + RAG'],
  ['react', 'D', 'ReAct agent'],
];

export function CafeBackground() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 1440 900"
      preserveAspectRatio="xMidYMax slice"
      style={sx('position: absolute; inset: 0; width: 100%; height: 100%')}
      dangerouslySetInnerHTML={{ __html: CAFE_SVG }}
    />
  );
}

export interface Status {
  tone: 'live' | 'demo' | 'checking';
  label: string;
  detail: string;
}

const SHORT: Record<Tab, string> = { rag: 'RAG flow', mcp: 'MCP server', llm: 'LLM + RAG', react: 'ReAct agent' };

/** Segmented tab control; the raised pill slides to the active tab. */
function Tabs({ tab }: { tab: Tab }) {
  const navRef = useRef<HTMLElement>(null);
  const [pill, setPill] = useState<{ left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const measure = () => {
      const el = navRef.current?.querySelector<HTMLElement>('[aria-current="page"]');
      if (el) setPill({ left: el.offsetLeft, width: el.offsetWidth });
    };
    measure();
    document.fonts?.ready.then(measure); // tab widths change once the web fonts load
  }, [tab]);
  return (
    <nav ref={navRef} aria-label="Assignment parts" className="wk-seg">
      {pill && <span aria-hidden="true" className="wk-seg-pill" style={{ left: pill.left, width: pill.width }} />}
      {TABS.map(([id, letter]) => (
        <a key={id} className="wk-tab" href={`#/${id}`} aria-current={tab === id ? 'page' : undefined}>
          <b>{letter}</b>
          {SHORT[id]}
        </a>
      ))}
    </nav>
  );
}

/** Small ring that fills as the workflow advances, with "3/10" inside. */
function StepRing({ n, total }: { n: number; total: number }) {
  const r = 17;
  const len = 2 * Math.PI * r;
  const done = Math.min(1, n / Math.max(1, total));
  return (
    <span style={sx('position: relative; width: 42px; height: 42px; flex: none; display: grid; place-items: center')}>
      <svg aria-hidden="true" width="42" height="42" viewBox="0 0 42 42" style={sx('position: absolute; inset: 0; transform: rotate(-90deg)')}>
        <circle cx="21" cy="21" r={r} fill="none" strokeWidth="3" style={{ stroke: ink(12) }} />
        <circle cx="21" cy="21" r={r} fill="none" strokeWidth="3" strokeLinecap="round" strokeDasharray={len} strokeDashoffset={len * (1 - done)} style={{ stroke: 'var(--jade)', transition: 'stroke-dashoffset .6s ease' }} />
      </svg>
      <span style={sx(`${MONO} font-size: 11px; font-weight: 600; letter-spacing: -0.02em`)}>
        {n}/{total}
      </span>
    </span>
  );
}

export function Header(props: {
  tab: Tab;
  stepNo: number;
  stepTotal: number;
  caption: string;
  theme: Theme;
  setTheme: (t: Theme) => void;
  status: Status;
}) {
  const { tab, theme, setTheme, status } = props;
  const dot = status.tone === 'live' ? 'var(--ok)' : status.tone === 'demo' ? 'var(--warn)' : ink(35);
  const night = theme === 'oolong';
  return (
    <header
      style={sx(fit(`position: absolute; left: 24px; top: 10px; width: 1392px;`) + ` height: 56px; padding: 0 8px 0 10px; display: flex; align-items: center; gap: 14px; border-radius: 18px; background: ${glass(66)}; border: 1px solid ${ink(12)}; backdrop-filter: blur(24px) saturate(150%); -webkit-backdrop-filter: blur(24px) saturate(150%); box-shadow: inset 0 1px 0 ${glass(90)}, 0 6px 20px rgba(10,30,22,0.10); z-index: 40`)}
    >
      <a href="#/rag" aria-label="Wandering Kettle, home" style={sx('display: flex; align-items: center; gap: 10px; flex: none; text-decoration: none; color: var(--ink)')}>
        <span style={sx(`width: 38px; height: 38px; border-radius: 11px; display: grid; place-items: center; background: linear-gradient(160deg,#3E806A,#22503D); box-shadow: inset 0 1px 0 ${glass(35)}, 0 2px 6px rgba(22,60,45,0.25)`)}>
          <svg aria-hidden="true" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M5.5 19.5h13l-1.1-6.6a3.2 3.2 0 0 0-3.2-2.7H9.8a3.2 3.2 0 0 0-3.2 2.7z" />
            <path d="M8.6 10.2C8.6 6 15.4 6 15.4 10.2" />
            <path d="M17.6 14.2l3-2.9" />
            <path d="M10 10.2h4" />
            <circle cx="12" cy="6.4" r="1.1" />
          </svg>
        </span>
        <span style={sx('display: flex; flex-direction: column; line-height: 1.1')}>
          <h1 style={sx("margin: 0; font-family: 'Young Serif', Georgia, serif; font-size: 19px; font-weight: 400; letter-spacing: -0.01em; white-space: nowrap")}>Wandering Kettle</h1>
          <span style={sx(`margin-top: 3px; ${MONO} font-size: 10.5px; letter-spacing: 0.02em; color: ${ink(58)}; white-space: nowrap`)}>café assistant</span>
        </span>
      </a>
      <Tabs tab={tab} />
      <div style={sx('flex: 1; min-width: 0; display: flex; align-items: center; gap: 10px')}>
        <StepRing n={props.stepNo} total={props.stepTotal} />
        <span aria-live="polite" title={props.caption} style={sx('min-width: 0; font-size: 13px; line-height: 1.3; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical')}>
          {props.caption}
        </span>
      </div>
      {status.tone !== 'live' && <span
        title={status.detail}
        style={sx(`flex: none; display: flex; align-items: center; gap: 7px; height: 32px; padding: 0 12px; border-radius: 999px; font-size: 12px; font-weight: 600; background: ${glass(55)}; border: 1px solid ${ink(12)}; white-space: nowrap`)}
      >
        <span style={sx(`width: 8px; height: 8px; border-radius: 4px; background: ${dot}; `)} />
        {status.label}
      </span>}
      <button
        className="wk-ib"
        onClick={() => setTheme(night ? 'celadon' : 'oolong')}
        aria-label={night ? 'Switch to day theme' : 'Switch to night theme'}
        title={night ? 'Day (Celadon)' : 'Night (Oolong)'}
      >
        {night ? (
          <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <circle cx="12" cy="12" r="4.2" />
            <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
          </svg>
        ) : (
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round">
            <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
          </svg>
        )}
      </button>
    </header>
  );
}

/** Named workflow steps under the header; a thin progress line when there are too many. */
export function Ribbon({ names, step, total }: { names: string[]; step: number; total?: number }) {
  if (names.length > 14 || !names.length) {
    const n = total ?? names.length;
    return (
      <div aria-hidden="true" style={sx(fit(`position: absolute; left: 40px; top: 79px; width: 1360px; height: 4px; border-radius: 2px; background: ${ink(14)}; overflow: hidden; z-index: 3`))}>
        <div style={sx(`height: 4px; width: ${Math.round(((step + 1) / Math.max(1, n)) * gx(1360))}px; border-radius: 2px; background: var(--jade); transition: width .6s ease`)} />
      </div>
    );
  }
  return (
    <ol
      aria-label="Workflow steps"
      style={sx(fit(`position: absolute; left: 24px; top: 70px; width: 1392px; height: 22px; margin: 0; padding: 0 16px; list-style: none; display: grid; grid-template-columns: repeat(${names.length}, minmax(0, 1fr)); align-items: center; border-radius: 11px; background: ${glass(50)}; backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px); z-index: 3`))}
    >
      {names.map((n, i) => {
        const dot = i < step ? 'background:var(--jade);' : i === step ? `background:var(--ink);box-shadow:0 0 0 3px ${ink(22)};` : `border:1.5px solid ${ink(38)};`;
        const text = i === step ? 'font-weight:600;color:var(--ink);' : i < step ? `color:${ink(72)};` : `color:${ink(48)};`;
        const line = i === names.length - 1 ? 'display:none;' : i < step ? 'background:var(--jade);' : `background:${ink(18)};`;
        return (
          <li key={i} aria-current={i === step ? 'step' : undefined} style={sx(`display: flex; align-items: center; gap: 6px; font-size: 12px; white-space: nowrap; min-width: 0; transition: color .4s; ${text}`)}>
            <span style={sx(`width: 8px; height: 8px; border-radius: 50%; flex: none; transition: background .4s, box-shadow .4s; ${dot}`)} />
            <span style={sx('overflow: hidden; text-overflow: ellipsis')}>{n}</span>
            <span style={sx(`flex: 1; min-width: 8px; height: 1px; margin-right: 8px; transition: background .4s; ${line}`)} />
          </li>
        );
      })}
    </ol>
  );
}

const ICONS: Record<string, ReactNode> = {
  router: (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="5" cy="12" r="2" />
      <path d="M7 12h4l4-6h4M11 12l4 6h4M11 12h8" />
    </svg>
  ),
  history: (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" />
      <path d="M3.5 4v4.5H8M12 7.5V12l3 2" />
    </svg>
  ),
  embed: (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round">
      <path d="M4 7h4M4 12h7M4 17h5" />
      <path d="M14 7l3 3-3 3" />
      <circle cx="19" cy="17" r="2" />
    </svg>
  ),
  qdrant: (
    <svg aria-hidden="true" width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M12 2.5l8.2 4.75v9.5L12 21.5l-8.2-4.75v-9.5z" />
      <path d="M12 12l8.2-4.75M12 12v9.5M12 12L3.8 7.25" />
    </svg>
  ),
  llm: (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M4 5h16v11H9l-5 4z" />
      <path d="M8 10h8M8 13h5" strokeLinecap="round" />
    </svg>
  ),
  client: (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="13" rx="2" />
      <path d="M7 9l3 2-3 2M12 13h4M9 20h6" />
    </svg>
  ),
  docs: (
    <svg aria-hidden="true" width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round">
      <path d="M3 6.5A1.5 1.5 0 0 1 4.5 5H9l2 2h8.5A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z" />
    </svg>
  ),
};

export function AppIcon({ kind, name, top, ring = '', dim = '', onClick, title }: { kind: keyof typeof ICONS; name: string; top: number; ring?: string; dim?: string; onClick?: () => void; title?: string }) {
  const tile = `width: 72px; height: 72px; padding: 0; border-radius: 20px; display: flex; align-items: center; justify-content: center; background: linear-gradient(160deg,#3E806A,#22503D); border: 1px solid ${glass(35)}; box-shadow: inset 0 1px 0 ${glass(35)}, 0 2px 6px rgba(22,60,45,0.25); transition: box-shadow .3s, transform .3s; ${ring}`;
  return (
    <div style={sx(fit(`position: absolute; left: 32px; top: ${top}px; width: 88px; display: flex; flex-direction: column; align-items: center; gap: 8px; transition: opacity .5s, filter .5s; z-index: 4; ${dim}`))}>
      {onClick ? (
        <button className="wk-app" onClick={onClick} title={title} aria-label={title ?? name} style={sx(tile + ' cursor: pointer;')}>
          {ICONS[kind]}
        </button>
      ) : (
        <div style={sx(tile)}>{ICONS[kind]}</div>
      )}
      <span style={sx(`font-size: 12px; font-weight: 600; text-align: center; padding: 1px 7px; border-radius: 6px; background: ${glass(60)}`)}>{name}</span>
    </div>
  );
}

export interface CursorSpec {
  x: number;
  y: number;
  op: number;
  color: string;
  label: string;
  delay: number;
  z: number;
}

export function Cursors({ cursors, pulse }: { cursors: CursorSpec[]; pulse: string }) {
  return (
    <>
      {cursors.map((c, i) => (
        <div
          key={i}
          aria-hidden="true"
          style={sx(`position: absolute; left: ${gx(c.x)}px; top: ${c.y}px; opacity: ${c.op}; transition: left 0.9s cubic-bezier(.4,0,.2,1) ${c.delay}s, top 0.9s cubic-bezier(.4,0,.2,1) ${c.delay}s, opacity .4s ease ${c.delay}s; pointer-events: none; display: flex; align-items: flex-start; gap: 2px; z-index: ${c.z}`)}
        >
          <span
            style={sx(`position: absolute; left: -11px; top: -11px; width: 24px; height: 24px; border-radius: 50%; border: 2px solid #FFFFFF; box-shadow: 0 0 0 2px ${c.color}; opacity: 0; animation: ${c.op === 0 ? 'none' : pulse} 0.7s ease-out ${c.delay + 0.85}s forwards`)}
          />
          <svg width="24" height="28" viewBox="0 0 26 30">
            <path d="M2 2 L2 24 L8 18 L12 28 L16 26 L12 17 L21 17 Z" fill={c.color} stroke="#FFFFFF" strokeWidth="2" strokeLinejoin="round" />
          </svg>
          <span style={sx(`${c.x > 1120 ? 'position: absolute; right: 26px; top: 0;' : ''} margin-top: 18px; white-space: nowrap; background: ${c.color}; color: #FFFFFF; font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 999px; border: 1px solid #FFFFFF; max-width: 420px; overflow: hidden; text-overflow: ellipsis`)}>
            {c.label}
          </span>
        </div>
      ))}
    </>
  );
}

export function Legend({ items }: { items: [string, string | string[]][] }) {
  return (
    <div
      style={sx(fit(`position: absolute; left: 1064px; top: 816px; width: 352px; height: 44px; padding: 0 14px; display: flex; align-items: center; justify-content: space-between; border-radius: 22px; background: ${glass(58)}; border: 1px solid ${ink(16)}; backdrop-filter: blur(22px); -webkit-backdrop-filter: blur(22px); z-index: 5`))}
    >
      {items.map(([name, color]) => (
        <span key={name} style={sx(`display: flex; align-items: center; gap: 6px; font-size: 12px; color: ${ink(88)}`)}>
          {(Array.isArray(color) ? color : [color]).map((c, i) => (
            <span key={i} style={sx(DOT(c) + (i ? ' margin-left: -4px;' : ''))} />
          ))}
          {name}
        </span>
      ))}
    </div>
  );
}

/**
 * The glass search bar. While idle it shows the running question (typed by the animation);
 * focus it to type your own. In demo mode it is read-only.
 */
export function AskBar(props: {
  label: string;
  shown: string;
  enabled: boolean;
  placeholder: string;
  onAsk: (q: string) => void;
  style?: string;
  prefix?: ReactNode;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => {
    if (!props.enabled) setDraft(null);
  }, [props.enabled]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const q = (draft ?? '').trim();
    if (q && props.enabled) props.onAsk(q);
    setDraft(null);
    (document.activeElement as HTMLElement | null)?.blur();
  };
  return (
    <form
      className="wk-ask"
      onSubmit={submit}
      style={sx(fit(`position: absolute; left: 400px; top: 808px; width: 640px; height: 60px; padding: 0 8px 0 22px; display: flex; align-items: center; gap: 12px; border-radius: 30px; background: ${glass(68)}; border: 1px solid ${ink(16)}; backdrop-filter: blur(26px) saturate(160%); -webkit-backdrop-filter: blur(26px) saturate(160%); box-shadow: inset 0 1px 0 ${glass(90)}, 0 1px 2px ${ink(8)}, 0 8px 22px rgba(22,60,45,0.10); transition: opacity .5s, filter .5s; z-index: 6; ${props.style ?? ''}`))}
    >
      {props.prefix}
      <label htmlFor={`ask-${props.label}`} className="sr-only">
        {props.label}
      </label>
      <input
        id={`ask-${props.label}`}
        value={draft ?? props.shown}
        readOnly={!props.enabled}
        placeholder={props.placeholder}
        title={props.enabled ? 'Type your own question and press Enter' : props.placeholder}
        onFocus={() => props.enabled && setDraft('')}
        onBlur={() => !draft && setDraft(null)}
        onChange={(e) => setDraft(e.target.value)}
        maxLength={500}
        style={sx("flex: 1; min-width: 0; height: 44px; border: 0; background: transparent; color: var(--ink); font-size: 16px; font-family: 'Schibsted Grotesk', system-ui, sans-serif; outline: none")}
      />
      <button
        type="submit"
        aria-label="Send"
        disabled={!props.enabled || !draft?.trim()}
        style={sx('width: 44px; height: 44px; flex: none; border: 0; border-radius: 22px; background: var(--ink); color: var(--paper); font-size: 18px; font-weight: 600')}
      >
        ↑
      </button>
    </form>
  );
}
