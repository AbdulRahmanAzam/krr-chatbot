//! The three café tools, shared by both MCP servers (the raw JSON-RPC one in `mcp.rs`
//! and the SDK one in `mcp_sdk.rs`), so they behave identically.

use anyhow::Result;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

use crate::{documents, embedding, store::VectorStore};

pub const COLLECTION: &str = "cafe_chunked";
pub const DEFAULT_TOP_K: u64 = 3;
pub const MAX_TOP_K: u64 = 10;

pub const SEARCH_DESC: &str = "Semantic search over The Wandering Kettle café documents. Returns the most relevant text chunks for a natural-language query.";
pub const LIST_DESC: &str = "List all available café source documents with their character counts.";
pub const GET_DESC: &str = "Retrieve the full text content of a specific café source document by filename.";

/// Why a tool call was refused before it ran (bad arguments): JSON-RPC "invalid params".
#[derive(Debug, PartialEq)]
pub struct InvalidArgs(pub String);

/// Clamps `top_k` to 1..=MAX_TOP_K, defaulting to DEFAULT_TOP_K.
pub fn clamp_top_k(v: Option<u64>) -> u64 {
    v.unwrap_or(DEFAULT_TOP_K).clamp(1, MAX_TOP_K)
}

/// `search_cafe`: embeds the query and returns the best chunks with their scores.
pub async fn search(store: &VectorStore, query: &str, top_k: u64) -> Result<Vec<Value>> {
    let vector = embedding::embed(&[query])
        .await?
        .into_iter()
        .next()
        .ok_or_else(|| anyhow::anyhow!("Gemini returned no embedding"))?;
    let results = store.search(COLLECTION, vector, top_k).await?;
    Ok(results
        .into_iter()
        .map(|r| json!({ "score": r.score, "source": r.source, "chunk_index": r.chunk_index, "content": r.content }))
        .collect())
}

/// `list_sources`: every `.txt` document with its size.
pub fn list_sources(data_dir: &str) -> Result<Vec<Value>> {
    Ok(documents::load_whole(Path::new(data_dir))?
        .iter()
        .map(|d| json!({ "filename": d.source, "characters": d.content.chars().count() }))
        .collect())
}

/// Resolves a requested filename to a document path. Only the exact names that
/// `list_sources` returns are allowed, so paths (`../x`, `C:x`, `/etc/passwd`), other
/// extensions and hidden files are all refused.
pub fn resolve_document(data_dir: &str, filename: &str) -> Result<PathBuf, InvalidArgs> {
    let name = filename.trim();
    let plain = !name.is_empty()
        && name.len() <= 128
        && name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        && !name.starts_with('.')
        && !name.contains("..")
        && name.ends_with(".txt");
    if !plain {
        return Err(InvalidArgs(format!("Invalid filename: {filename} (use a name from list_sources, e.g. menu_drinks.txt)")));
    }
    let known = documents::load_whole(Path::new(data_dir))
        .map(|d| d.iter().any(|d| d.source == name))
        .unwrap_or(false);
    if !known {
        return Err(InvalidArgs(format!("Document not found: {name} (call list_sources to see the available files)")));
    }
    Ok(Path::new(data_dir).join(name))
}

/// `get_document`: the full text of one source document.
pub fn get_document(data_dir: &str, filename: &str) -> Result<Result<String, String>, InvalidArgs> {
    let path = resolve_document(data_dir, filename)?;
    Ok(std::fs::read_to_string(path).map_err(|e| format!("Read failed: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    const DIR: &str = "data/documents";

    #[test]
    fn top_k_is_clamped() {
        assert_eq!(clamp_top_k(None), 3);
        assert_eq!(clamp_top_k(Some(0)), 1);
        assert_eq!(clamp_top_k(Some(50)), 10);
        assert_eq!(clamp_top_k(Some(5)), 5);
    }

    #[test]
    fn list_sources_has_all_seven_documents() {
        let s = list_sources(DIR).unwrap();
        assert_eq!(s.len(), 7);
        assert!(s.iter().all(|d| d["characters"].as_u64().unwrap() > 0));
    }

    #[test]
    fn get_document_reads_a_known_file() {
        let text = get_document(DIR, "faq.txt").unwrap().unwrap();
        assert!(text.contains("Wandering Kettle"));
    }

    #[test]
    fn path_guard_refuses_everything_outside_the_document_list() {
        for bad in [
            "../secrets.txt", "..\\secrets.txt", "/etc/passwd", "C:\\Windows\\win.ini", "C:secrets.txt",
            "data/documents/faq.txt", ".env", "faq.txt/..", "faq", "faq.md", "", "   ", "nope.txt",
            "faq.txt\0.png", "%2e%2e/faq.txt", "../../Cargo.toml",
        ] {
            assert!(resolve_document(DIR, bad).is_err(), "should refuse {bad:?}");
        }
        assert!(resolve_document(DIR, " faq.txt ").is_ok(), "surrounding spaces are trimmed");
    }
}
