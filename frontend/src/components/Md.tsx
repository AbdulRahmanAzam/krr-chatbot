import { mdInline } from '../lib/answer';

/** Shows an LLM answer (possibly still being typed) with its light markdown rendered. */
export function Md({ text }: { text: string }) {
  return (
    <>
      {text.split('\n').map((raw, i) => {
        const heading = /^#+\s/.test(raw);
        const line = raw.replace(/^#+\s+/, '').replace(/^\s*[-*]\s+/, '• ').replace(/\s{2,}$/, '');
        if (/^\s*\|?\s*:?-{3,}/.test(line)) return null; // table rule
        return (
          <div key={i} style={{ minHeight: line.trim() ? undefined : '0.6em', fontWeight: heading ? 600 : undefined }}>
            {mdInline(line).map((p, j) =>
              typeof p === 'string' ? (
                <span key={j}>{p}</span>
              ) : 'b' in p ? (
                <strong key={j}>{p.b}</strong>
              ) : (
                <code key={j} className="mono" style={{ fontSize: '0.92em' }}>
                  {p.code}
                </code>
              ),
            )}
          </div>
        );
      })}
    </>
  );
}
