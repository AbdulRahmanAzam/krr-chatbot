"""Records live runs from the Rust server as the page's demo replays.

Run with the server up (cargo run --bin server):
    python frontend/scripts/record-demos.py llm      # the 8 Part C questions  -> src/fixtures/recorded/llm.json
    python frontend/scripts/record-demos.py react    # the ReAct scenarios     -> src/fixtures/recorded/react.json

A run that ends in an error is not saved, so a rate-limited run never becomes a demo.
Runs already recorded are kept; pass --again to record them anew.
"""
import json
import pathlib
import re
import sys
import time
import urllib.parse
import urllib.request

sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
BASE = 'http://localhost:8787'
HERE = pathlib.Path(__file__).resolve().parent.parent / 'src' / 'fixtures'
SESSION = f'recorder-{int(time.time())}'


def questions(screen: str) -> list[str]:
    ts = (HERE / 'index.ts').read_text(encoding='utf-8')
    if screen == 'llm':
        block = ts[ts.index('export const LLM_QUESTIONS'):]
        block = block[: block.index('];')]
        return [m[1] for m in re.findall(r"text: (['\"])(.*?)\1, kind", block)]
    raise SystemExit('react scenarios: pass the questions on the command line')


def record(screen: str, q: str) -> list[dict] | None:
    url = f'{BASE}/api/{screen}?q={urllib.parse.quote(q)}&session={SESSION}'
    events = []
    with urllib.request.urlopen(url, timeout=900) as r:
        for raw in r:
            line = raw.decode('utf-8').strip()
            if line.startswith('data: '):
                ev = json.loads(line[6:])
                if ev.get('type') != 'saved':
                    events.append(ev)
    if any(e.get('type') == 'error' for e in events) or not any(e.get('type') == 'done' for e in events):
        err = next((e for e in events if e.get('type') == 'error'), {})
        print(f'  ✗ not saved: {err.get("message", "no done event")[:120]}')
        return None
    return events


def main() -> None:
    screen = sys.argv[1] if len(sys.argv) > 1 else 'llm'
    again = '--again' in sys.argv
    extra = [a for a in sys.argv[2:] if not a.startswith('--')]
    qs = extra or questions(screen)
    out = HERE / 'recorded' / f'{screen}.json'
    out.parent.mkdir(exist_ok=True)
    runs = json.loads(out.read_text(encoding='utf-8')) if out.exists() else {}
    try:
        for q in qs:
            if q in runs and not again:
                print(f'= {q[:70]} (kept)')
                continue
            print(f'→ {q[:70]}')
            evs = record(screen, q)
            if evs:
                runs[q] = evs
                out.write_text(json.dumps(runs, ensure_ascii=False, indent=1), encoding='utf-8')
                print(f'  ✓ {len(evs)} events')
    finally:
        urllib.request.urlopen(urllib.request.Request(f'{BASE}/api/history?session={SESSION}', method='DELETE'))
    print(f'{len(runs)} runs in {out}')


if __name__ == '__main__':
    main()
