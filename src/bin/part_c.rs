//! Part C: the LLM connected to the MCP tools (see src/rag_mcp.rs for the pipeline).
//!
//!   cargo run --bin part-c                  the 8 test questions
//!   cargo run --bin part-c -- "question"    one question of your own

use anyhow::Result;
use wandering_kettle::mcp_client::{McpClient, serve_if_requested};
use wandering_kettle::{config, embedding, llm, rag_mcp};

const QUESTIONS: [(&str, &str); 8] = [
    ("What coffee drinks do you serve and how much do they cost?", "menu"),
    ("Can I bring my dog to the café?", "policy"),
    ("Do you have dairy-free options for someone who is lactose intolerant?", "allergens"),
    ("Who is the owner and what's the story behind the café name?", "story"),
    ("What are your opening hours on Saturday, and is there step-free access?", "two topics; only the hours are in the documents"),
    ("What is the capital of France?", "out of scope: no tool call, polite refusal"),
    ("Do you offer catering services for events?", "café-related but not in the documents"),
    ("Hi there!", "greeting: no tool call"),
];

#[tokio::main]
async fn main() -> Result<()> {
    config::load_env();
    let (qdrant_url, data_dir) = (config::qdrant_url(), config::data_dir());
    if serve_if_requested(&qdrant_url, &data_dir).await? {
        return Ok(());
    }

    println!("=== Part C: LLM + RAG through MCP — The Wandering Kettle ===\n");
    let mcp = McpClient::spawn_self(&[]).await?;
    let info = mcp.initialize().await?;
    println!("MCP server: {} (stdio, child process) · protocol {}", info["serverInfo"]["name"], info["protocolVersion"]);
    println!("LLM: Groq {} | Embeddings: Gemini {} (inside the MCP server)", llm::MODEL, embedding::MODEL);
    println!(
        "Safeguards: prompt rules · relevance cutoff (≥ {:.2} and within {:.2} of the best) · answer check\n",
        rag_mcp::MIN_RELEVANCE,
        rag_mcp::MAX_GAP
    );

    let own: Vec<String> = std::env::args().skip(1).filter(|a| !a.starts_with("--")).collect();
    let questions: Vec<(String, String)> = if own.is_empty() {
        QUESTIONS.iter().map(|(q, k)| (q.to_string(), k.to_string())).collect()
    } else {
        vec![(own.join(" "), "your question".into())]
    };

    let mut passed = 0;
    for (i, (question, kind)) in questions.iter().enumerate() {
        println!("─── Q{}: \"{question}\" ({kind}) ───\n", i + 1);
        let out = rag_mcp::answer_traced(&mcp, &data_dir, question, None).await?;
        if out.used_tool {
            println!("  1. Tool decision: call search_cafe for {:?}", out.queries);
            println!("  2. MCP tools/call search_cafe → {} chunk(s) kept, {} dropped by the cutoff", out.chunks.len(), out.dropped.len());
            for (src, content, score) in &out.chunks {
                let header = content.lines().filter(|l| !l.trim().is_empty()).nth(1).unwrap_or("").trim();
                println!("       [{score:.4}] {src} · {header}");
            }
            for (src, score) in &out.dropped {
                println!("       [{score:.4}] {src} (dropped)");
            }
        } else {
            println!("  1. Tool decision: no tool needed (not a café question)");
        }
        println!("\n  Answer:\n");
        for line in out.answer.lines() {
            println!("    {line}");
        }
        println!();
        for c in &out.checks {
            println!("  {} {}: {}", if c.ok { "✓" } else { "✗" }, c.rule, c.note);
        }
        if out.checks.iter().all(|c| c.ok) {
            passed += 1;
        }
        println!("\n");
    }
    println!("Rule checks passed on {passed}/{} questions.", questions.len());
    println!("=== Part C complete ===");
    Ok(())
}
