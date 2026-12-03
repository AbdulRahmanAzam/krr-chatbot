//! Part C: an LLM connected to the café's MCP tools.
//!
//! question → the LLM decides whether to call `search_cafe` → the app invokes it through
//! the MCP client → safeguard drops weak matches → the chunks become the context →
//! the LLM answers under the rules in `RAG_SYSTEM_PROMPT` → the answer is checked.
//!
//! Safeguards against hallucination:
//! 1. the prompt rules (answer only from context, cite files, say when the documents
//!    don't cover something, decline off-topic questions);
//! 2. a relevance cutoff: chunks scoring under `MIN_RELEVANCE`, or more than `MAX_GAP`
//!    below the best match, never reach the LLM; a question the documents don't cover
//!    gets an empty context and the refusal sentence;
//! 3. a check after the answer: every cited file must be one that was retrieved, and an
//!    answer with no context must be a refusal.

use anyhow::Result;
use serde::Serialize;
use serde_json::{Value, json};
use std::time::Instant;
use tokio::sync::mpsc::UnboundedSender;

use crate::live::{doc_lines, section_range};
use crate::llm::{self, ChatMessage};
use crate::mcp_client::{McpClient, to_llm_tool};

/// Chunks scoring below this cosine similarity are dropped before the LLM sees them.
/// Measured in Part A: every right section scored ≥ 0.658, while the best chunk for an
/// unanswerable question ("catering") scored 0.612.
pub const MIN_RELEVANCE: f32 = 0.62;
/// ...and so are chunks more than this far below the best match (off-topic neighbours).
pub const MAX_GAP: f32 = 0.06;
/// At most this many chunks go into the context.
pub const MAX_CHUNKS: usize = 5;

pub const REFUSAL: &str = "I don't have enough information in our café documents to answer that.";

pub const DECIDE_SYSTEM: &str = r#"You are the assistant for The Wandering Kettle café. You have one tool, search_cafe, that searches the café's documents (menu, drinks, prices, allergens, opening hours, access, location, FAQs, policies, staff notes, the café's story).
- For ANY question about the café, call search_cafe with a short, focused query. If the question asks about several things, call it once per thing.
- For greetings, thanks, or questions unrelated to the café, do NOT call the tool: reply in one or two sentences, and politely decline off-topic questions.
- Never state café facts without searching first."#;

#[derive(Debug, Clone, Serialize)]
pub struct Check {
    pub rule: &'static str,
    pub ok: bool,
    pub note: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct Outcome {
    pub used_tool: bool,
    pub queries: Vec<String>,
    /// (source, chunk text, score) that reached the LLM.
    pub chunks: Vec<(String, String, f32)>,
    /// (source, score) retrieved but dropped by the relevance floor.
    pub dropped: Vec<(String, f32)>,
    pub answer: String,
    pub checks: Vec<Check>,
}

type Tx = UnboundedSender<Value>;

fn send(tx: Option<&Tx>, v: Value) {
    if let Some(tx) = tx {
        let _ = tx.send(v);
    }
}

fn msg(role: &str, content: &str) -> ChatMessage {
    ChatMessage { role: role.into(), content: Some(content.into()), tool_calls: None, tool_call_id: None }
}

/// Files cited in an answer, e.g. "(menu_drinks.txt)".
pub fn cited_files(answer: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for word in answer.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_' || c == '.')) {
        let w = word.trim_matches('.');
        if w.len() > 4 && w.ends_with(".txt") && !out.iter().any(|o| o == w) {
            out.push(w.to_string());
        }
    }
    out
}

/// Safeguard 3: checks the answer against what was retrieved.
pub fn check_answer(answer: &str, used_tool: bool, sources: &[String]) -> Vec<Check> {
    let cited = cited_files(answer);
    let refused = answer.contains("don't have enough information") || answer.contains("do not have enough information");
    let mut checks = Vec::new();
    let stray: Vec<&String> = cited.iter().filter(|c| !sources.contains(c)).collect();
    checks.push(Check {
        rule: "citations",
        ok: stray.is_empty(),
        note: if stray.is_empty() {
            if cited.is_empty() { "no file cited".into() } else { format!("cites only retrieved files: {}", cited.join(", ")) }
        } else {
            format!("cites files that were not retrieved: {}", stray.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", "))
        },
    });
    if used_tool {
        if sources.is_empty() {
            checks.push(Check { rule: "no context → refuse", ok: refused, note: if refused { "no chunk passed the relevance floor and the answer says so".into() } else { "no relevant context, but the answer did not refuse".into() } });
        } else {
            checks.push(Check { rule: "grounded", ok: refused || !cited.is_empty(), note: if !cited.is_empty() { "answer cites its sources".into() } else if refused { "context was not enough; the answer says so".into() } else { "answer cites no source".into() } });
        }
    } else {
        checks.push(Check { rule: "no café facts without a search", ok: cited.is_empty(), note: if cited.is_empty() { "answered without the tool and without café facts".into() } else { "cited a file without searching".into() } });
    }
    checks
}

/// Runs Part C for one question. `tx` receives the steps for the visualizer.
pub async fn answer_traced(mcp: &McpClient, data_dir: &str, question: &str, tx: Option<&Tx>) -> Result<Outcome> {
    let t0 = Instant::now();
    let tools: Vec<llm::ToolDef> = mcp.list_tools().await?.iter().filter(|t| t["name"] == "search_cafe").map(to_llm_tool).collect();
    send(tx, json!({ "type": "start", "question": question, "llm_model": llm::MODEL, "embed_model": crate::embedding::MODEL, "transport": "mcp", "min_relevance": MIN_RELEVANCE, "max_gap": MAX_GAP }));
    send(tx, json!({ "type": "system", "prompt": llm::RAG_SYSTEM_PROMPT, "decide_prompt": DECIDE_SYSTEM }));

    // 1. Tool decision.
    let t = Instant::now();
    let decide = vec![msg("system", DECIDE_SYSTEM), msg("user", question)];
    let resp = llm::chat_with_tools(&decide, &tools).await?;
    let calls: Vec<(String, Value)> = resp
        .tool_calls
        .clone()
        .unwrap_or_default()
        .into_iter()
        .filter(|c| c.function.name == "search_cafe")
        .map(|c| {
            let args: Value = serde_json::from_str(&c.function.arguments).unwrap_or_else(|_| json!({ "query": question }));
            let q = args["query"].as_str().map(str::trim).filter(|q| !q.is_empty()).unwrap_or(question).to_string();
            (q, args)
        })
        .take(3)
        .collect();
    let used_tool = !calls.is_empty();
    send(tx, json!({
        "type": "decision", "tool": used_tool, "ms": t.elapsed().as_millis(),
        "calls": calls.iter().map(|(q, _)| json!({ "name": "search_cafe", "query": q })).collect::<Vec<_>>(),
        "reason": resp.reasoning.as_deref().map(|r| r.chars().take(400).collect::<String>()),
    }));

    if !used_tool {
        // Small talk or off-topic: the model answered without the documents.
        let answer = resp.content.as_deref().map(str::trim).filter(|a| !a.is_empty()).map(str::to_string);
        let answer = match answer {
            Some(a) => a,
            None => llm::chat(&llm::build_direct_prompt(question, &[])).await?,
        };
        let checks = check_answer(&answer, false, &[]);
        send(tx, json!({ "type": "answer", "text": answer, "ms": t.elapsed().as_millis() }));
        send(tx, json!({ "type": "checks", "checks": checks }));
        send(tx, json!({ "type": "done", "ms": t0.elapsed().as_millis() }));
        return Ok(Outcome { used_tool, queries: vec![], chunks: vec![], dropped: vec![], answer, checks });
    }

    // 2. MCP invocation: one tools/call per query, in parallel.
    let t = Instant::now();
    let replies = futures_util::future::join_all(calls.iter().map(|(q, _)| {
        let args = json!({ "query": q, "top_k": 3 });
        send(tx, json!({ "type": "rpc", "dir": "req", "method": "tools/call", "body": json!({ "name": "search_cafe", "arguments": args }).to_string() }));
        mcp.call_tool("search_cafe", args)
    }))
    .await;
    let mut found: Vec<(String, String, f32, Option<u64>)> = Vec::new();
    for (reply, (q, _)) in replies.into_iter().zip(&calls) {
        let out = reply?;
        send(tx, json!({ "type": "rpc", "dir": if out.is_error { "err" } else { "res" }, "method": format!("search_cafe · {q}"), "body": out.text.chars().take(1500).collect::<String>() }));
        if out.is_error {
            anyhow::bail!("search_cafe failed: {}", out.text);
        }
        let items: Vec<Value> = serde_json::from_str(&out.text).unwrap_or_default();
        for it in items {
            let (src, content) = (it["source"].as_str().unwrap_or("").to_string(), it["content"].as_str().unwrap_or("").to_string());
            let score = it["score"].as_f64().unwrap_or(0.0) as f32;
            let idx = it["chunk_index"].as_u64();
            if !found.iter().any(|f| f.0 == src && f.3 == idx) {
                found.push((src, content, score, idx));
            }
        }
    }
    found.sort_by(|a, b| b.2.total_cmp(&a.2));

    // 3. Safeguard: relevance floor.
    let best = found.first().map(|f| f.2).unwrap_or(0.0);
    let (kept, below): (Vec<_>, Vec<_>) = found.into_iter().partition(|f| f.2 >= MIN_RELEVANCE && f.2 >= best - MAX_GAP);
    let kept: Vec<_> = kept.into_iter().take(MAX_CHUNKS).collect();
    let hit_json = |f: &(String, String, f32, Option<u64>)| {
        let lines = doc_lines(data_dir, &f.0);
        let (section, from, to) = section_range(&lines, &f.1);
        json!({ "source": f.0, "chunk_index": f.3, "score": f.2, "section": section, "from": from, "to": to, "content": f.1, "lines": lines })
    };
    send(tx, json!({
        "type": "hits", "ms": t.elapsed().as_millis(), "min_relevance": MIN_RELEVANCE,
        "hits": kept.iter().map(hit_json).collect::<Vec<_>>(),
        "dropped": below.iter().map(|f| json!({ "source": f.0, "score": f.2, "chunk_index": f.3 })).collect::<Vec<_>>(),
    }));

    // 4. Context → answer.
    let chunks: Vec<(String, String, f32)> = kept.iter().map(|f| (f.0.clone(), f.1.clone(), f.2)).collect();
    let messages = llm::build_rag_prompt_with_history(question, &chunks, &[]);
    send(tx, json!({ "type": "prompt", "messages": messages.iter().map(|m| json!({ "role": m.role, "content": m.content })).collect::<Vec<_>>() }));
    let t = Instant::now();
    let answer = if chunks.is_empty() { REFUSAL.to_string() } else { llm::chat(&messages).await?.trim().to_string() };
    send(tx, json!({ "type": "answer", "text": answer, "ms": t.elapsed().as_millis(), "skipped_llm": chunks.is_empty() }));

    // 5. Check the answer.
    let mut sources: Vec<String> = Vec::new();
    for c in &chunks {
        if !sources.contains(&c.0) {
            sources.push(c.0.clone());
        }
    }
    let mut answer = answer;
    let mut checks = check_answer(&answer, true, &sources);
    // A failed check gets one retry with the problem spelled out; the retried answer is
    // checked again and kept only if it passes more checks.
    if !chunks.is_empty() && checks.iter().any(|c| !c.ok) {
        let problems: Vec<String> = checks.iter().filter(|c| !c.ok).map(|c| c.note.clone()).collect();
        send(tx, json!({ "type": "retry", "problems": problems }));
        let mut again = messages.clone();
        again.push(ChatMessage { role: "assistant".into(), content: Some(answer.clone()), tool_calls: None, tool_call_id: None });
        again.push(msg("user", &format!(
            "Your answer broke the rules: {}. Rewrite it using only the context, and cite the file name after each claim, e.g. ({}).",
            problems.join("; "),
            sources.first().map(String::as_str).unwrap_or("faq.txt")
        )));
        if let Ok(fixed) = llm::chat(&again).await {
            let fixed_checks = check_answer(fixed.trim(), true, &sources);
            if fixed_checks.iter().filter(|c| c.ok).count() > checks.iter().filter(|c| c.ok).count() {
                answer = fixed.trim().to_string();
                checks = fixed_checks;
                send(tx, json!({ "type": "answer", "text": answer, "ms": t.elapsed().as_millis(), "retried": true }));
            }
        }
    }
    send(tx, json!({ "type": "checks", "checks": checks }));
    send(tx, json!({ "type": "done", "ms": t0.elapsed().as_millis() }));
    Ok(Outcome {
        used_tool,
        queries: calls.into_iter().map(|c| c.0).collect(),
        chunks,
        dropped: below.into_iter().map(|f| (f.0, f.2)).collect(),
        answer,
        checks,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn citations_are_extracted() {
        assert_eq!(cited_files("Yes (faq.txt). Also see menu_food.txt, and faq.txt."), ["faq.txt", "menu_food.txt"]);
        assert!(cited_files("No files here. txt").is_empty());
    }

    #[test]
    fn answer_checks_catch_stray_citations_and_missing_refusals() {
        let srcs = vec!["faq.txt".to_string()];
        assert!(check_answer("Dogs are welcome on the terrace (faq.txt).", true, &srcs).iter().all(|c| c.ok));
        assert!(!check_answer("Dogs are welcome (story.txt).", true, &srcs)[0].ok);
        assert!(check_answer(REFUSAL, true, &[]).iter().all(|c| c.ok));
        assert!(!check_answer("We cater weddings!", true, &[])[1].ok);
        assert!(check_answer("Paris is lovely, but I can only help with café questions.", false, &[]).iter().all(|c| c.ok));
    }
}
