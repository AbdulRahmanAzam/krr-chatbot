// Cursor colours and shared style fragments from the design canvas.
export const C = { purple: '#6A3FA3', blue: '#2456C4', brown: '#8A5530', black: '#101814' };
// Agent cursor colours; the RAG flow can run up to 3 search + 5 reader agents at once.
export const AGENTS = [C.blue, C.brown, C.black, '#1F7A5C', '#B23A48', '#C07A12', '#3E7FA8', '#7A4E9A'];

export const glow = (c: string) => `box-shadow: 0 0 0 3px ${c}, 0 0 28px ${c};`;
export const ink = (pct: number) => `color-mix(in srgb,var(--ink) ${pct}%,transparent)`;
export const glass = (pct: number) => `color-mix(in srgb,var(--glass) ${pct}%,transparent)`;

export const SHOWN = 'opacity:1;transform:none;';
export const HIDDEN = 'opacity:0;transform:translateY(14px) scale(0.97);';
export const DIM = 'opacity:0.36;filter:saturate(0.5);';
/** Dims a glass window. No filter here: filter on the same element breaks backdrop-filter. */
export const DIM_WIN = 'opacity:0.5;';

/** Frosted glass window over the café scene. */
export const WIN = `border-radius: 18px; overflow: hidden; background: ${glass(58)}; border: 1px solid ${ink(16)}; backdrop-filter: blur(26px) saturate(150%); -webkit-backdrop-filter: blur(26px) saturate(150%); box-shadow: inset 0 1px 0 ${glass(90)}, 0 1px 2px ${ink(8)}, 0 8px 22px rgba(22,60,45,0.10);`;
export const WIN_BAR = `height: 36px; padding: 0 14px; display: flex; align-items: center; gap: 8px; border-bottom: 1px solid ${ink(13)}; font-size: 12px; font-weight: 600;`;
export const PILL = `padding: 6px 10px; border-radius: 999px; background: ${glass(64)};`;
export const MONO = `font-family: 'IBM Plex Mono', ui-monospace, monospace;`;
export const DOT = (c: string) => `width: 10px; height: 10px; border-radius: 5px; flex: none; background: ${c}; border: 1px solid ${ink(26)};`;
