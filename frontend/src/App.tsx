import { useEffect, useState } from 'react';
import { CafeBackground, type Tab, type Theme } from './components/Chrome';
import { useBackend } from './lib/api';
import { DESIGN_H, DESIGN_W, geo, layoutFor } from './lib/geo';
import RagFlow from './screens/RagFlow';
import McpScreen from './screens/McpScreen';
import LlmScreen from './screens/LlmScreen';
import ReactScreen from './screens/ReactScreen';

const TABS: Tab[] = ['rag', 'mcp', 'llm', 'react'];
const tabFromHash = (): Tab => {
  const t = window.location.hash.replace(/^#\/?/, '') as Tab;
  return TABS.includes(t) ? t : 'rag';
};

function initialTheme(): Theme {
  const fromUrl = new URLSearchParams(window.location.search).get('theme');
  if (fromUrl === 'celadon' || fromUrl === 'oolong') return fromUrl;
  try {
    const t = localStorage.getItem('wk-theme');
    if (t === 'celadon' || t === 'oolong') return t;
  } catch {
    /* storage blocked */
  }
  return 'celadon';
}

/** Stage scale and horizontal stretch for the current window (see lib/geo). */
function useLayout() {
  const [l, setL] = useState(() => layoutFor(window.innerWidth, window.innerHeight));
  useEffect(() => {
    const on = () => setL(layoutFor(window.innerWidth, window.innerHeight));
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return l;
}

export default function App() {
  const [tab, setTab] = useState<Tab>(tabFromHash);
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const backend = useBackend();
  const { scale, kx, stageH } = useLayout();
  geo.kx = kx; // read by fit()/gx() while the screens render

  useEffect(() => {
    const on = () => setTab(tabFromHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);

  const setTheme = (t: Theme) => {
    try {
      localStorage.setItem('wk-theme', t);
    } catch {
      /* storage blocked */
    }
    setThemeState(t);
  };

  const props = { theme, setTheme, backend };
  return (
    <div className={`stage-wrap th-${theme}`} style={{ background: 'var(--ground)' }}>
      <main className={`stage th-${theme}`} style={{ width: DESIGN_W * kx, height: stageH, transform: `translate(-50%, -50%) scale(${scale})` }}>
        <CafeBackground />
        <div style={{ position: 'absolute', left: 0, right: 0, top: (stageH - DESIGN_H) / 2, height: DESIGN_H }}>
        {tab === 'rag' && <RagFlow {...props} />}
        {tab === 'mcp' && <McpScreen {...props} />}
        {tab === 'llm' && <LlmScreen {...props} />}
        {tab === 'react' && <ReactScreen {...props} />}
        </div>
      </main>
    </div>
  );
}
