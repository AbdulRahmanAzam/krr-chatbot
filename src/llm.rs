use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const MODEL: &str = "openai/gpt-oss-120b";
const GROQ_URL: &str = "https://api.groq.com/openai/v1/chat/completions";

pub const RAG_SYSTEM_PROMPT: &str = r#"You are a helpful assistant for The Wandering Kettle café.

RULES:
1. Answer ONLY using the provided context. Do not use prior knowledge.
2. Cite sources by filename after each claim, e.g. (menu_drinks.txt).
3. If the context does not contain enough information, say: "I don't have enough information in our café documents to answer that." If it covers only part of the question, answer that part and say which part the documents do not cover.
4. Keep answers concise and friendly.
5. If a question is unrelated to the café, politely decline and explain you can only help with café-related topics.
6. When something is not in the context, say the documents do not mention it (e.g. "the drink menu (menu_drinks.txt) doesn't list wine") instead of stating that the café does not offer it."#;

#[derive(Serialize, Clone, Debug)]
pub struct ChatMessage {
    pub role: String,
    pub content: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_calls: Option<Vec<ToolCallMessage>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tool_call_id: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct ToolCallMessage {
    pub id: String,
    #[serde(rename = "type")]
    pub call_type: String,
    pub function: FunctionCall,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct FunctionCall {
    pub name: String,
    pub arguments: String,
}

#[derive(Serialize)]
pub struct ToolDef {
    #[serde(rename = "type")]
    pub tool_type: String,
    pub function: FunctionDef,
}

#[derive(Serialize)]
pub struct FunctionDef {
    pub name: String,
    pub description: String,
    pub parameters: Value,
}

// ── Simple chat (Part C) ──

#[derive(Serialize)]
struct ChatRequest<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    temperature: f32,
    max_completion_tokens: u32,
}

#[derive(Deserialize)]
struct ChatResponse {
    choices: Vec<Choice>,
}

#[derive(Deserialize)]
struct Choice {
    message: ResponseMessage,
    finish_reason: Option<String>,
}

#[derive(Deserialize)]
pub struct ResponseMessage {
    pub content: Option<String>,
    pub tool_calls: Option<Vec<ToolCallMessage>>,
    /// gpt-oss models on Groq return their reasoning text here.
    #[serde(default)]
    pub reasoning: Option<String>,
}

/// How many times a rate-limited (HTTP 429) Groq call is retried.
const MAX_RETRIES: u64 = 8;

/// Waits as long as Groq's `retry-after` header asks, or backs off 5, 10, 15… seconds when
/// it is missing. A longer wait than `GROQ_MAX_WAIT` seconds (default 90) means the daily
/// token quota is used up: interactive use fails at once, while batch runs can set a larger
/// value (e.g. `GROQ_MAX_WAIT=1200`) to wait for the quota to come back.
async fn wait_for_rate_limit(resp: &reqwest::Response, attempt: u64) -> Result<()> {
    let asked = resp
        .headers()
        .get("retry-after")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse::<f64>().ok());
    let max_wait = std::env::var("GROQ_MAX_WAIT").ok().and_then(|v| v.parse::<f64>().ok()).unwrap_or(90.0);
    if let Some(s) = asked.filter(|s| *s > max_wait) {
        anyhow::bail!("Groq rate limit (daily token quota) reached; it resets in about {} min", (s / 60.0).ceil() as u64);
    }
    let cap = max_wait.max(60.0) as u64;
    let secs = asked.map(|s| s.ceil() as u64 + 1).unwrap_or(5 * attempt).clamp(1, cap);
    eprintln!("    ⏳ Rate limited, waiting {secs}s...");
    tokio::time::sleep(std::time::Duration::from_secs(secs)).await;
    Ok(())
}

pub async fn chat(messages: &[ChatMessage]) -> Result<String> {
    let api_key = get_key()?;
    let client = reqwest::Client::new();

    let mut attempt = 0u64;
    let resp = loop {
        let resp = client
            .post(GROQ_URL)
            .header("Authorization", format!("Bearer {api_key}"))
            .json(&ChatRequest {
                model: MODEL,
                messages,
                temperature: 0.3,
                max_completion_tokens: 1024,
            })
            .send()
            .await
            .context("Cannot connect to Groq API")?;
        if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS && attempt < MAX_RETRIES {
            attempt += 1;
            wait_for_rate_limit(&resp, attempt).await?;
            continue;
        }
        break resp;
    };

    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        anyhow::bail!("Groq API returned {status}: {body}");
    }

    let parsed: ChatResponse = resp.json().await.context("Failed to parse Groq response")?;
    parsed
        .choices
        .into_iter()
        .next()
        .and_then(|c| c.message.content)
        .context("No response from Groq")
}

// ── Tool-calling chat (Part D) ──

#[derive(Serialize)]
struct ToolChatRequest<'a> {
    model: &'a str,
    messages: &'a [ChatMessage],
    tools: &'a [ToolDef],
    /// Lets the model ask for several tools in one turn (the agent runs them concurrently).
    parallel_tool_calls: bool,
    temperature: f32,
    max_completion_tokens: u32,
}

pub struct ToolChatResponse {
    pub content: Option<String>,
    pub reasoning: Option<String>,
    pub tool_calls: Option<Vec<ToolCallMessage>>,
    pub finish_reason: String,
}

pub async fn chat_with_tools(
    messages: &[ChatMessage],
    tools: &[ToolDef],
) -> Result<ToolChatResponse> {
    let api_key = get_key()?;
    let client = reqwest::Client::new();

    for attempt in 0..MAX_RETRIES as u32 {
        let resp = client
            .post(GROQ_URL)
            .header("Authorization", format!("Bearer {api_key}"))
            .json(&ToolChatRequest {
                model: MODEL,
                messages,
                tools,
                parallel_tool_calls: true,
                temperature: 0.3,
                max_completion_tokens: 2048,
            })
            .send()
            .await
            .context("Cannot connect to Groq API")?;

        if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            wait_for_rate_limit(&resp, attempt as u64 + 1).await?;
            continue;
        }

        if !resp.status().is_success() {
            let status = resp.status();
            let body = resp.text().await.unwrap_or_default();
            anyhow::bail!("Groq API returned {status}: {body}");
        }

        let parsed: ChatResponse = resp.json().await.context("Failed to parse Groq response")?;
        let choice = parsed.choices.into_iter().next().context("No response")?;

        return Ok(ToolChatResponse {
            content: choice.message.content,
            reasoning: choice.message.reasoning,
            tool_calls: choice.message.tool_calls,
            finish_reason: choice.finish_reason.unwrap_or_default(),
        });
    }

    anyhow::bail!("Groq API rate limited after {MAX_RETRIES} retries")
}

pub fn build_rag_prompt(query: &str, context_chunks: &[(String, String, f32)]) -> Vec<ChatMessage> {
    let mut context = String::new();
    for (i, (source, content, score)) in context_chunks.iter().enumerate() {
        context.push_str(&format!(
            "--- Source: {} (relevance: {:.2}) ---\n{}\n\n",
            source,
            score,
            content.trim()
        ));
        if i >= 4 {
            break;
        }
    }

    vec![
        ChatMessage {
            role: "system".into(),
            content: Some(RAG_SYSTEM_PROMPT.into()),
            tool_calls: None,
            tool_call_id: None,
        },
        ChatMessage {
            role: "user".into(),
            content: Some(format!("Context from café documents:\n\n{context}\nQuestion: {query}")),
            tool_calls: None,
            tool_call_id: None,
        },
    ]
}

fn get_key() -> Result<String> {
    std::env::var("GROQ_API_KEY")
        .context("GROQ_API_KEY not set. Get one from https://console.groq.com/keys")
}

// ── Routing and conversation memory (visualizer RAG flow) ──

/// What the router decided a message needs.
#[derive(Debug, Clone, Serialize)]
pub struct Route {
    /// "cafe" (search the documents), "smalltalk" or "off_topic" (answer without a search).
    pub route: String,
    pub reason: String,
    /// The message rewritten as a standalone search query (follow-ups resolved from history).
    pub search_query: String,
    /// One query per distinct thing asked (1-3); a multi-part question is searched part by part.
    pub search_queries: Vec<String>,
}

pub const ROUTER_PROMPT: &str = r#"You route messages for The Wandering Kettle café assistant. Decide whether the latest message needs a search of the café's documents (menu, drinks, prices, allergens, opening hours, access, location, FAQs, policies, staff notes, the café's story).

Reply with ONE JSON object and nothing else:
{"route": "cafe" | "smalltalk" | "off_topic", "reason": "<one short sentence>", "search_queries": ["<standalone search query>", ...]}

- "cafe": anything that could be answered from the café's documents, including follow-ups such as "how much is it?". Rewrite follow-ups into standalone queries using the conversation so far. Give ONE query per distinct thing asked (at most 3): "vegan pastries and Saturday hours" becomes ["vegan pastries", "Saturday opening hours"]. Keep each query short (the key words, e.g. "dogs allowed inside") and never add the café's name.
- "smalltalk": greetings, thanks, goodbyes, "who are you", chit-chat with no café fact asked.
- "off_topic": questions unrelated to the café (general knowledge, coding, other businesses).
For smalltalk and off_topic, search_queries is []. When unsure, choose "cafe"."#;

pub const DIRECT_SYSTEM_PROMPT: &str = r#"You are the assistant for The Wandering Kettle café. The router decided this message needs no search of the café documents, so you have NO café facts available.
- For greetings, thanks or small talk: reply briefly and warmly and offer help with café questions (menu, hours, allergens, policies).
- For off-topic questions: politely decline and explain you can only help with café-related topics.
Never state café facts (prices, hours, items, policies) in this reply. Keep it to one or two sentences."#;

fn msg(role: &str, content: String) -> ChatMessage {
    ChatMessage { role: role.into(), content: Some(content), tool_calls: None, tool_call_id: None }
}

/// Earlier turns as plain chat messages (question, answer).
fn history_messages(history: &[(String, String)]) -> Vec<ChatMessage> {
    history
        .iter()
        .flat_map(|(q, a)| [msg("user", q.clone()), msg("assistant", a.clone())])
        .collect()
}

/// Asks the LLM whether a message needs the café documents. Falls back to "cafe" with the
/// message itself as the query if the reply cannot be parsed.
/// `toc` lists the documents' section titles, so queries can use the documents' own wording.
pub async fn route(question: &str, history: &[(String, String)], toc: &str) -> Result<Route> {
    let convo: String = history
        .iter()
        .map(|(q, a)| format!("User: {q}\nAssistant: {}\n", a.chars().take(400).collect::<String>()))
        .collect();
    let contents = if toc.is_empty() {
        String::new()
    } else {
        format!("The café documents and their sections (use this wording in queries when it fits, e.g. \"vegan\" -> \"without animal products\"):\n{toc}\n\n")
    };
    let user = if convo.is_empty() {
        format!("{contents}Latest message: {question}")
    } else {
        format!("{contents}Conversation so far:\n{convo}\nLatest message: {question}")
    };
    let reply = chat(&[msg("system", ROUTER_PROMPT.into()), msg("user", user)]).await?;
    let fallback = Route {
        route: "cafe".into(),
        reason: "router reply was not JSON; searching to be safe".into(),
        search_query: question.into(),
        search_queries: vec![question.into()],
    };
    let (Some(a), Some(b)) = (reply.find('{'), reply.rfind('}')) else { return Ok(fallback) };
    let Ok(v) = serde_json::from_str::<Value>(&reply[a..=b]) else { return Ok(fallback) };
    let route = match v["route"].as_str() {
        Some(r @ ("cafe" | "smalltalk" | "off_topic")) => r.to_string(),
        _ => return Ok(fallback),
    };
    let mut search_queries: Vec<String> = v["search_queries"]
        .as_array()
        .map(|a| a.iter().filter_map(|q| q.as_str()).map(|q| q.trim().to_string()).filter(|q| !q.is_empty()).take(3).collect())
        .unwrap_or_default();
    if search_queries.is_empty()
        && let Some(q) = v["search_query"].as_str().map(str::trim).filter(|q| !q.is_empty()) {
            search_queries.push(q.to_string());
        }
    if route != "cafe" {
        search_queries.clear();
    } else if search_queries.is_empty() {
        search_queries.push(question.into());
    }
    Ok(Route { route, reason: v["reason"].as_str().unwrap_or("").to_string(), search_query: search_queries.join(" · "), search_queries })
}

/// The RAG prompt with earlier turns between the system prompt and the new question.
pub fn build_rag_prompt_with_history(query: &str, chunks: &[(String, String, f32)], history: &[(String, String)]) -> Vec<ChatMessage> {
    let mut base = build_rag_prompt(query, chunks);
    if chunks.is_empty() {
        base[1] = msg("user", format!("Context from café documents:\n\n(no document section was relevant enough to this question)\n\nQuestion: {query}"));
    }
    let user = base.pop().expect("user message");
    base.extend(history_messages(history));
    base.push(user);
    base
}

/// The prompt for a message the router sent straight to the LLM (no search).
pub fn build_direct_prompt(query: &str, history: &[(String, String)]) -> Vec<ChatMessage> {
    let mut m = vec![msg("system", DIRECT_SYSTEM_PROMPT.into())];
    m.extend(history_messages(history));
    m.push(msg("user", query.into()));
    m
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The visualizer shows the rules from its own copy of the prompt before the backend
    /// answers; this fails if the two ever differ.
    #[test]
    fn frontend_copy_of_the_rag_prompt_matches() {
        let ts = std::fs::read_to_string("frontend/src/fixtures/index.ts").unwrap().replace("\r\n", "\n");
        assert!(ts.contains(&format!("export const RAG_SYSTEM_PROMPT = `{RAG_SYSTEM_PROMPT}`;")), "update RAG_SYSTEM_PROMPT in frontend/src/fixtures/index.ts");
    }

    #[test]
    fn rag_prompt_puts_history_before_the_question() {
        let chunks = vec![("faq.txt".to_string(), "ANIMALS\nDogs on the terrace.".to_string(), 0.7f32)];
        let history = vec![("Can I bring my dog?".to_string(), "Yes, on the terrace (faq.txt).".to_string())];
        let m = build_rag_prompt_with_history("And cats?", &chunks, &history);
        let roles: Vec<&str> = m.iter().map(|m| m.role.as_str()).collect();
        assert_eq!(roles, ["system", "user", "assistant", "user"]);
        let last = m.last().unwrap().content.as_deref().unwrap();
        assert!(last.contains("Source: faq.txt") && last.ends_with("Question: And cats?"));
        let empty = build_rag_prompt_with_history("Wine?", &[], &[]);
        assert!(empty[1].content.as_deref().unwrap().contains("no document section was relevant"));
    }
}
