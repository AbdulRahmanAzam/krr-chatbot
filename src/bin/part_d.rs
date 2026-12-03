//! Part D: the ReAct agent (src/agent.rs), with its tools served over MCP.
//!
//!   cargo run --bin part-d                  challenge question + 5 scenarios + error handling
//!   cargo run --bin part-d -- --errors      only the error-handling checks
//!   cargo run --bin part-d -- "question"    one question of your own

use anyhow::Result;
use std::sync::Arc;
use wandering_kettle::agent::ReActAgent;
use wandering_kettle::mcp_client::{McpClient, serve_if_requested};
use wandering_kettle::{config, embedding, llm};

const CHALLENGE: &str = "I'm planning to visit the café with my cat. Can I sit outside, what food options are available, and are there any allergy considerations I should know about?";

const SCENARIOS: [(&str, &str); 5] = [
    ("What are the cheapest items I can get — both food and drinks?", "Multi-tool: food and drink menus"),
    ("I'm vegan and free on Wednesday — can I visit and what can I eat?", "Dependent steps: opening hours, then vegan options"),
    ("What guidelines do staff follow for opening and closing the café?", "Deep retrieval: staff handbook procedures"),
    ("Compare the café's story with its allergen policy — what do they have in common?", "Cross-document reasoning"),
    ("What is the WiFi password and can I book a private room?", "Partial info: WiFi is documented, private rooms are not"),
];

fn print_answer(answer: &str) {
    println!("  ┌─ Final Answer ─────────────────────────────────────");
    for line in answer.lines() {
        println!("  │ {line}");
    }
    println!("  └───────────────────────────────────────────────────\n");
}

/// Error handling, shown without depending on what the LLM happens to do.
async fn error_checks(agent: &ReActAgent, mcp: &Arc<McpClient>) -> Result<()> {
    println!("{}", "═".repeat(60));
    println!("  Error handling\n");
    let cases = [
        ("invalid tool name", "order_pizza", r#"{"size": "large"}"#),
        ("malformed JSON arguments", "search_cafe", r#"{"query": "dogs""#),
        ("arguments not an object", "get_document", r#"["faq.txt"]"#),
        ("missing required argument", "search_cafe", r#"{}"#),
        ("path traversal", "get_document", r#"{"filename": "../.env"}"#),
        ("file that does not exist", "get_document", r#"{"filename": "wine_list.txt"}"#),
    ];
    for (label, tool, args) in cases {
        let (text, is_error) = agent.execute_tool(tool, args).await;
        println!("  {} {label}: {tool}({args})", if is_error { "✓" } else { "✗" });
        println!("      → returned to the LLM: {}", text.lines().next().unwrap_or(""));
    }

    println!("\n  Max iterations: a run limited to 1 step must still end with an answer.");
    let mut limited = ReActAgent::new(mcp.clone()).await?;
    limited.max_iterations = 1;
    let answer = limited.run("List every drink on the menu with its price, then every food item with its price.").await?;
    print_answer(&answer);
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    config::load_env();
    let (qdrant_url, data_dir) = (config::qdrant_url(), config::data_dir());
    if serve_if_requested(&qdrant_url, &data_dir).await? {
        return Ok(());
    }

    println!("=== Part D: ReAct Agent — The Wandering Kettle ===\n");
    let mcp = Arc::new(McpClient::spawn_self(&[]).await?);
    let agent = ReActAgent::new(mcp.clone()).await?;
    println!("LLM: Groq {} | Embeddings: Gemini {}", llm::MODEL, embedding::MODEL);
    println!("Tools (from the MCP server's tools/list): {}", agent.tool_names().join(", "));
    println!("Max iterations per question: {}\n", agent.max_iterations);

    let args: Vec<String> = std::env::args().skip(1).collect();
    if args.iter().any(|a| a == "--errors") {
        return error_checks(&agent, &mcp).await;
    }
    let own: Vec<&String> = args.iter().filter(|a| !a.starts_with("--")).collect();
    let questions: Vec<(String, String)> = if !own.is_empty() {
        vec![(own.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(" "), "Your question".into())]
    } else {
        std::iter::once((CHALLENGE.to_string(), "Challenge test: several dependent and complementary lookups".to_string()))
            .chain(SCENARIOS.iter().map(|(q, s)| (q.to_string(), s.to_string())))
            .collect()
    };

    for (i, (question, scenario)) in questions.iter().enumerate() {
        println!("{}", "═".repeat(60));
        println!("  Scenario {}: {scenario}", i + 1);
        println!("  Q: \"{question}\"\n");
        let answer = agent.run(question).await?;
        print_answer(&answer);
    }
    if own.is_empty() {
        error_checks(&agent, &mcp).await?;
    }
    println!("=== Part D complete ===");
    Ok(())
}
