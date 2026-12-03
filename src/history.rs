//! Run history for the visualizer: every finished run (question, answer, route, sources and
//! the full event trace) is appended to a JSON Lines file, so the page can list past runs,
//! replay one without calling the APIs again, and give the router and the LLM the earlier
//! turns of a session as conversation memory.

use anyhow::Result;
use serde_json::{Value, json};
use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

static LOCK: Mutex<()> = Mutex::new(());

fn path() -> PathBuf {
    PathBuf::from(std::env::var("HISTORY_FILE").unwrap_or_else(|_| "var/history.jsonl".into()))
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0)
}

fn read_all() -> Vec<Value> {
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    std::fs::read_to_string(path())
        .map(|t| t.lines().filter_map(|l| serde_json::from_str(l).ok()).collect())
        .unwrap_or_default()
}

/// Saves one finished run and returns its id.
pub fn save(screen: &str, session: &str, question: &str, events: &[Value]) -> Result<String> {
    let ts = now_ms();
    let id = format!("{ts:x}-{}", events.len());
    let of = |t: &str| events.iter().find(|e| e["type"] == t).cloned().unwrap_or(Value::Null);
    let answer = match screen {
        "mcp" => Value::Null,
        _ => events.iter().rev().find(|e| e["type"] == "answer").map(|e| e["text"].clone()).unwrap_or(Value::Null),
    };
    let sources: Vec<Value> = {
        let mut s: Vec<String> = of("hits")["hits"]
            .as_array()
            .map(|h| h.iter().filter_map(|x| x["source"].as_str().map(str::to_string)).collect())
            .unwrap_or_default();
        s.dedup();
        s.into_iter().map(Value::from).collect()
    };
    let rec = json!({
        "id": id, "ts": ts as u64, "screen": screen, "session": session, "question": question,
        "answer": answer, "route": of("route")["route"], "sources": sources,
        "ms": of("done")["ms"], "events": events,
    });
    let p = path();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open(&p)?;
    writeln!(f, "{rec}")?;
    Ok(id)
}

/// Newest first, without the event traces. `session` limits the list to one browser session.
pub fn list(session: Option<&str>, limit: usize) -> Vec<Value> {
    let mut all = read_all();
    all.retain(|r| session.is_none_or(|s| r["session"] == s));
    all.iter()
        .rev()
        .take(limit)
        .map(|r| {
            let mut r = r.clone();
            if let Some(o) = r.as_object_mut() {
                o.remove("events");
            }
            r
        })
        .collect()
}

pub fn get(id: &str) -> Option<Value> {
    read_all().into_iter().find(|r| r["id"] == id)
}

/// The last `n` answered turns of a session, oldest first, as (question, answer).
pub fn turns(session: &str, n: usize) -> Vec<(String, String)> {
    if session.is_empty() {
        return Vec::new();
    }
    let all = read_all();
    let mut t: Vec<(String, String)> = all
        .iter()
        .filter(|r| r["session"] == session && r["screen"] == "rag")
        .filter_map(|r| Some((r["question"].as_str()?.to_string(), r["answer"].as_str()?.to_string())))
        .collect();
    let skip = t.len().saturating_sub(n);
    t.drain(..skip);
    t
}

/// Forgets one session's runs.
pub fn clear(session: &str) -> Result<usize> {
    let all = read_all();
    let keep: Vec<&Value> = all.iter().filter(|r| r["session"] != session).collect();
    let removed = all.len() - keep.len();
    let _g = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let body: String = keep.iter().map(|r| format!("{r}\n")).collect();
    std::fs::write(path(), body)?;
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Saved runs come back newest first, per session, and as memory turns oldest first.
    #[test]
    fn save_list_get_turns_and_clear() {
        let file = std::env::temp_dir().join(format!("wk-history-test-{}.jsonl", now_ms()));
        // SAFETY: this is the only test that touches HISTORY_FILE.
        unsafe { std::env::set_var("HISTORY_FILE", &file) };
        let run = |q: &str, a: &str| {
            vec![
                json!({ "type": "start", "question": q }),
                json!({ "type": "route", "route": "cafe" }),
                json!({ "type": "hits", "hits": [{ "source": "faq.txt" }, { "source": "faq.txt" }] }),
                json!({ "type": "answer", "text": a }),
                json!({ "type": "done", "ms": 5 }),
            ]
        };
        let a = save("rag", "s1", "first?", &run("first?", "one")).unwrap();
        save("rag", "s1", "second?", &run("second?", "two")).unwrap();
        save("rag", "s2", "other?", &run("other?", "x")).unwrap();

        let l = list(Some("s1"), 10);
        assert_eq!(l.len(), 2);
        assert_eq!(l[0]["question"], "second?");
        assert_eq!(l[0]["sources"], json!(["faq.txt"]));
        assert!(l[0].get("events").is_none());
        assert_eq!(get(&a).unwrap()["events"].as_array().unwrap().len(), 5);
        assert_eq!(turns("s1", 1), vec![("second?".to_string(), "two".to_string())]);
        assert_eq!(turns("s1", 5).len(), 2);
        assert_eq!(clear("s1").unwrap(), 2);
        assert_eq!(list(None, 10).len(), 1);
        let _ = std::fs::remove_file(file);
    }
}
