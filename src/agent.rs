//! Part D: a ReAct agent written as an explicit loop (no agent framework).
//!
//! Each iteration the LLM either calls tools (Act) or answers (final). The application —
//! not the LLM — executes every tool call through the MCP client, returns the result as a
//! `tool` message (Observe), and keeps the whole conversation in `messages`, so later
//! iterations can build on earlier results. The tool list itself comes from the MCP
//! server's `tools/list`.
//!
//! Error handling:
//! - max iterations: after `max_iterations` the agent stops calling tools and is asked to
//!   answer from what it has gathered, saying what is missing;
//! - invalid tool name, malformed or missing arguments, failed tools: the error text goes
//!   back to the LLM as the tool result, so it can correct itself on the next iteration;
//! - LLM/API failures: retried on rate limits, otherwise returned as `Err`.

use anyhow::Result;
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;
use tokio::sync::mpsc::UnboundedSender;

use crate::llm::{self, ChatMessage};
use crate::mcp_client::{McpClient, to_llm_tool};

pub const MAX_ITERATIONS: usize = 8;
/// search_cafe results per call are capped here, so each observation stays small enough to
/// keep the whole conversation in the model's context (and under the API's token limits).
pub const MAX_TOP_K: u64 = 5;

pub const AGENT_SYSTEM: &str = r#"You are a helpful ReAct agent for The Wandering Kettle café. You answer questions by reasoning step-by-step and calling tools to find information.

RULES:
1. ALWAYS use tools to find information — never answer from memory.
2. Plan first. Split the question into its parts and, in ONE step, call search_cafe once per part (several tool calls in the same response). Use later steps only for follow-ups that depend on what you found, e.g. get_document when a search result is cut short.
3. Don't repeat a search you have already made, and only call list_sources when you need exact filenames. If two searches for the same thing find nothing new, the documents don't cover it: say so instead of searching again (the documents may also use other words, e.g. "terrace" for outdoor seating).
4. Cite sources by filename in your final answer, e.g. (menu_drinks.txt).
5. Separate what the documents confirm from what they do not mention. If the documents don't contain something, say so explicitly — do NOT make up information.
6. If a tool returns an error, read it and fix the call (e.g. use a filename from list_sources).
7. Answer as soon as you have enough evidence. Keep answers concise and helpful."#;

const FINAL_NUDGE: &str = "You have reached the step limit. Do not call any more tools. Answer now using only the tool results above, cite the files, and say clearly which parts of the question the documents did not cover.";

/// One step of the ReAct loop, reported to an optional observer (the live visualizer).
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum AgentEvent {
    Think { it: usize, text: String },
    Act { it: usize, calls: Vec<ToolCallInfo> },
    Observe { it: usize, results: Vec<ToolResultInfo> },
    /// The step limit was reached; the next answer is forced from the evidence so far.
    Limit { it: usize, max: usize },
    Answer { it: usize, text: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolCallInfo {
    pub name: String,
    pub args: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ToolResultInfo {
    pub name: String,
    pub args: String,
    pub result: String,
    /// The tool failed or the call was invalid; `result` holds the error the LLM sees.
    pub error: bool,
    /// How long this call's worker took (the calls of one step run in parallel).
    pub ms: u64,
}

pub struct ReActAgent {
    mcp: Arc<McpClient>,
    tools: Vec<llm::ToolDef>,
    tool_names: Vec<String>,
    pub max_iterations: usize,
}

fn msg(role: &str, content: Option<String>) -> ChatMessage {
    ChatMessage { role: role.into(), content, tool_calls: None, tool_call_id: None }
}

impl ReActAgent {
    /// Connects to an MCP server through `mcp`: handshake, then `tools/list`.
    pub async fn new(mcp: Arc<McpClient>) -> Result<Self> {
        mcp.initialize().await?;
        let listed = mcp.list_tools().await?;
        let tool_names = listed.iter().filter_map(|t| t["name"].as_str().map(str::to_string)).collect();
        Ok(Self { tools: listed.iter().map(to_llm_tool).collect(), tool_names, mcp, max_iterations: MAX_ITERATIONS })
    }

    pub fn tool_names(&self) -> &[String] {
        &self.tool_names
    }

    pub async fn run(&self, question: &str) -> Result<String> {
        self.run_traced(question, None).await
    }

    /// Same loop as `run`, and also sends every think / act / observe / answer step to `events`.
    pub async fn run_traced(&self, question: &str, events: Option<&UnboundedSender<AgentEvent>>) -> Result<String> {
        let emit = |e: AgentEvent| {
            if let Some(tx) = events {
                let _ = tx.send(e);
            }
        };
        let mut messages = vec![msg("system", Some(AGENT_SYSTEM.into())), msg("user", Some(question.into()))];
        // Calls already made in this run (tool name + normalised arguments).
        let done_calls = std::sync::Mutex::new(std::collections::HashSet::<String>::new());
        let max = self.max_iterations.max(1);

        for iteration in 1..=max {
            println!("  [Iteration {iteration}/{max}]");
            let resp = llm::chat_with_tools(&messages, &self.tools).await?;

            let Some(tool_calls) = resp.tool_calls.clone().filter(|c| !c.is_empty()) else {
                // No tool calls: this is the final answer.
                if let Some(answer) = resp.content.as_deref().map(str::trim).filter(|a| !a.is_empty()) {
                    println!();
                    emit(AgentEvent::Answer { it: iteration, text: answer.to_string() });
                    return Ok(answer.to_string());
                }
                // Empty reply: ask again.
                messages.push(msg("assistant", resp.content.clone()));
                messages.push(msg("user", Some("Please provide your answer based on the information gathered.".into())));
                continue;
            };

            // Think: the model's reasoning, or text it wrote next to its tool calls.
            let thought = resp
                .reasoning
                .as_deref()
                .filter(|t| !t.trim().is_empty())
                .or(resp.content.as_deref().filter(|t| !t.trim().is_empty()));
            if let Some(t) = thought {
                println!("    💭 {}", t.trim().replace('\n', "\n    "));
                emit(AgentEvent::Think { it: iteration, text: t.trim().to_string() });
            }

            // Act: keep the assistant's tool-call message in the history.
            messages.push(ChatMessage {
                role: "assistant".into(),
                content: resp.content.clone(),
                tool_calls: Some(tool_calls.clone()),
                tool_call_id: None,
            });
            emit(AgentEvent::Act {
                it: iteration,
                calls: tool_calls.iter().map(|tc| ToolCallInfo { name: tc.function.name.clone(), args: tc.function.arguments.clone() }).collect(),
            });

            // One worker per tool call, all running at the same time; results keep the
            // order of the calls, so the conversation history is deterministic.
            let done_calls = &done_calls;
            let results = futures_util::future::join_all(tool_calls.iter().map(|tc| async move {
                println!("    🔧 Tool: {}({})", tc.function.name, tc.function.arguments);
                let t = std::time::Instant::now();
                let key = call_key(&tc.function.name, &tc.function.arguments);
                let repeat = !done_calls.lock().unwrap().insert(key);
                let (text, error) = if repeat {
                    (format!("You already called {} with these arguments earlier in this conversation; use that result instead of calling it again.", tc.function.name), true)
                } else {
                    self.execute_tool(&tc.function.name, &tc.function.arguments).await
                };
                (text, error, t.elapsed().as_millis() as u64)
            }))
            .await;

            // Observe: every result goes back to the LLM as a `tool` message.
            let mut observed = Vec::new();
            for (tc, (text, error, ms)) in tool_calls.iter().zip(results) {
                let preview: String = text.chars().take(200).collect();
                println!("    👁 {}{}{}", if error { "Error: " } else { "Result: " }, preview.replace('\n', " "), if text.chars().count() > 200 { "..." } else { "" });
                observed.push(ToolResultInfo { name: tc.function.name.clone(), args: tc.function.arguments.clone(), result: text.clone(), error, ms });
                messages.push(ChatMessage { role: "tool".into(), content: Some(text), tool_calls: None, tool_call_id: Some(tc.id.clone()) });
            }
            emit(AgentEvent::Observe { it: iteration, results: observed });
            println!();
        }

        // Step limit reached: one last call without tools, answering from the evidence.
        println!("  [Limit] {max} iterations reached; asking for a final answer from the evidence");
        emit(AgentEvent::Limit { it: max, max });
        messages.push(msg("user", Some(FINAL_NUDGE.into())));
        let answer = match llm::chat(&messages).await {
            Ok(a) if !a.trim().is_empty() => a.trim().to_string(),
            _ => "I reached the maximum number of reasoning steps without a complete answer.".to_string(),
        };
        emit(AgentEvent::Answer { it: max, text: answer.clone() });
        Ok(answer)
    }

    /// Runs one tool call through MCP. Returns (text for the LLM, is_error). Problems the
    /// LLM caused are caught here and explained, instead of failing the whole run.
    pub async fn execute_tool(&self, name: &str, args: &str) -> (String, bool) {
        if !self.tool_names.iter().any(|t| t == name) {
            return (format!("Error: unknown tool '{name}'. Available tools: {}.", self.tool_names.join(", ")), true);
        }
        let mut parsed: Value = match args.trim() {
            "" => Value::Object(Default::default()),
            a => match serde_json::from_str(a) {
                Ok(v @ Value::Object(_)) => v,
                Ok(_) => return (format!("Error: arguments for {name} must be a JSON object, got: {a}"), true),
                Err(e) => return (format!("Error: arguments for {name} are not valid JSON ({e}). Send an object such as {{\"query\": \"...\"}}."), true),
            },
        };
        if name == "search_cafe"
            && let Some(k) = parsed.get("top_k").and_then(Value::as_u64).filter(|k| *k > MAX_TOP_K) {
                println!("      (top_k {k} capped at {MAX_TOP_K})");
                parsed["top_k"] = Value::from(MAX_TOP_K);
            }
        match self.mcp.call_tool(name, parsed).await {
            Ok(out) if out.is_error => (format!("Error: {}", out.text.trim_start_matches("Error ").trim()), true),
            Ok(out) if out.text.trim().is_empty() || out.text.trim() == "[]" => ("No results found.".into(), false),
            Ok(out) => (out.text, false),
            Err(e) => (format!("Error: the MCP server could not run {name}: {e}"), true),
        }
    }
}

/// Identifies a tool call regardless of whitespace or key order in its JSON arguments.
fn call_key(name: &str, args: &str) -> String {
    // A search is the same search whatever its word order, filler words or top_k.
    if name == "search_cafe"
        && let Some(q) = serde_json::from_str::<Value>(args).ok().and_then(|v| v.get("query").and_then(Value::as_str).map(str::to_lowercase)) {
            const FILLER: &[&str] = &["the", "a", "an", "at", "of", "for", "in", "on", "and", "or", "do", "you", "is", "are", "any", "there", "wandering", "kettle", "cafe", "café"];
            let words: std::collections::BTreeSet<&str> =
                q.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty() && !FILLER.contains(w)).collect();
            return format!("{name}:{words:?}");
        }
    let canonical = serde_json::from_str::<Value>(args)
        .map(|v| match v {
            Value::Object(m) => {
                let sorted: std::collections::BTreeMap<_, _> = m.into_iter().map(|(k, v)| (k, v.to_string().to_lowercase())).collect();
                format!("{sorted:?}")
            }
            other => other.to_string(),
        })
        .unwrap_or_else(|_| args.trim().to_string());
    format!("{name}:{canonical}")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mcp::McpServer;

    async fn agent() -> ReActAgent {
        let server = McpServer::new("http://localhost:6334", "data/documents").await.unwrap();
        ReActAgent::new(Arc::new(McpClient::in_process(Arc::new(server)))).await.unwrap()
    }

    #[tokio::test]
    async fn tools_come_from_the_mcp_server() {
        let a = agent().await;
        assert_eq!(a.tool_names(), ["search_cafe", "list_sources", "get_document"]);
    }

    #[tokio::test]
    async fn invalid_tool_and_malformed_arguments_are_reported_to_the_llm() {
        let a = agent().await;
        let (t, err) = a.execute_tool("drop_database", "{}").await;
        assert!(err && t.contains("unknown tool") && t.contains("search_cafe"), "{t}");
        let (t, err) = a.execute_tool("get_document", "{\"filename\": ").await;
        assert!(err && t.contains("not valid JSON"), "{t}");
        let (t, err) = a.execute_tool("get_document", "[\"faq.txt\"]").await;
        assert!(err && t.contains("must be a JSON object"), "{t}");
        let (t, err) = a.execute_tool("get_document", "{}").await;
        assert!(err && t.contains("Missing required param: filename"), "{t}");
        let (t, err) = a.execute_tool("get_document", "{\"filename\": \"secrets.txt\"}").await;
        assert!(err && t.contains("Document not found"), "{t}");
    }

    #[test]
    fn repeated_calls_are_recognised() {
        assert_eq!(call_key("search_cafe", r#"{"query":"Dogs","top_k":3}"#), call_key("search_cafe", r#"{ "top_k": 3, "query": "dogs" }"#));
        assert_ne!(call_key("search_cafe", r#"{"query":"dogs"}"#), call_key("search_cafe", r#"{"query":"cats"}"#));
        assert_ne!(call_key("search_cafe", "{}"), call_key("list_sources", "{}"));
        // Same words in another order, with filler words or another top_k: still a repeat.
        assert_eq!(
            call_key("search_cafe", r#"{"query":"outdoor seating Wandering Kettle patio","top_k":5}"#),
            call_key("search_cafe", r#"{"query":"outdoor seating patio Wandering Kettle","top_k":10}"#)
        );
        assert_eq!(call_key("search_cafe", r#"{"query":"Outdoor seating?"}"#), call_key("search_cafe", r#"{"query":"outdoor seating at the café"}"#));
        assert_ne!(call_key("get_document", r#"{"filename":"faq.txt"}"#), call_key("get_document", r#"{"filename":"story.txt"}"#));
    }

    #[tokio::test]
    async fn valid_calls_return_the_tool_text() {
        let a = agent().await;
        let (t, err) = a.execute_tool("list_sources", "").await;
        assert!(!err && t.contains("menu_food.txt"), "{t}");
        let (t, err) = a.execute_tool("get_document", "{\"filename\": \"faq.txt\"}").await;
        assert!(!err && t.contains("ANIMALS"), "{t}");
    }
}
