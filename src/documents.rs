use anyhow::Result;
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct Document {
    pub id: String,
    pub source: String,
    pub content: String,
    pub chunk_index: Option<usize>,
}

pub fn load_whole(dir: &Path) -> Result<Vec<Document>> {
    let mut docs = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().is_some_and(|e| e == "txt") {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let content = std::fs::read_to_string(&path)?;
            docs.push(Document {
                id: name.clone(),
                source: name,
                content,
                chunk_index: None,
            });
        }
    }
    docs.sort_by(|a, b| a.source.cmp(&b.source));
    Ok(docs)
}

pub fn load_chunked(dir: &Path) -> Result<Vec<Document>> {
    let mut docs = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().is_some_and(|e| e == "txt") {
            let name = path.file_name().unwrap().to_string_lossy().into_owned();
            let content = std::fs::read_to_string(&path)?;
            for (i, chunk) in chunk_by_section(&content).into_iter().enumerate() {
                docs.push(Document {
                    id: format!("{}#{}", name, i),
                    source: name.clone(),
                    content: chunk,
                    chunk_index: Some(i),
                });
            }
        }
    }
    docs.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(docs)
}

pub fn is_header(line: &str) -> bool {
    let t = line.trim();
    t.len() > 2
        && t.chars().any(|c| c.is_alphabetic())
        && t.chars().filter(|c| c.is_alphabetic()).all(|c| c.is_uppercase())
}

fn chunk_by_section(text: &str) -> Vec<String> {
    let lines: Vec<&str> = text.lines().collect();
    let title = lines
        .iter()
        .find(|l| l.contains("Wandering Kettle"))
        .copied()
        .unwrap_or("");

    let mut chunks = Vec::new();
    let mut header = String::new();
    let mut body = String::new();

    for line in &lines {
        if line.contains("Wandering Kettle") {
            continue;
        }
        if is_header(line) {
            if !header.is_empty() {
                chunks.push(format!("{}\n\n{}\n{}", title, header, body.trim()));
            }
            header = line.to_string();
            body.clear();
        } else {
            body.push_str(line);
            body.push('\n');
        }
    }

    if !header.is_empty() {
        chunks.push(format!("{}\n\n{}\n{}", title, header, body.trim()));
    }

    if chunks.is_empty() {
        chunks.push(text.to_string());
    }

    chunks
}

const STOPWORDS: [&str; 48] = [
    "a", "an", "the", "is", "are", "do", "does", "you", "your", "i", "my", "me", "we", "can", "to", "of",
    "for", "and", "or", "in", "on", "at", "it", "what", "when", "where", "who", "how", "with", "there",
    "any", "have", "has", "this", "that", "be", "get", "go", "some", "something", "need", "much", "along",
    "while", "okay", "place", "s", "here",
];

/// Lower-cased content words of a text (stopwords removed).
pub fn keywords(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .map(str::to_lowercase)
        .filter(|w| w.len() > 1 && !STOPWORDS.contains(&w.as_str()))
        .collect()
}

/// Keyword baseline for Part A: ranks documents by how many times the query's content
/// words occur in them (exact word match, no synonyms). Returns (doc index, score),
/// best first, only documents with at least one match.
pub fn keyword_search(docs: &[Document], query: &str) -> Vec<(usize, f32)> {
    let terms = keywords(query);
    let mut scored: Vec<(usize, f32)> = docs
        .iter()
        .enumerate()
        .map(|(i, d)| {
            let words = keywords(&d.content);
            (i, terms.iter().map(|t| words.iter().filter(|w| *w == t).count() as f32).sum())
        })
        .filter(|(_, s)| *s > 0.0)
        .collect();
    scored.sort_by(|a, b| b.1.total_cmp(&a.1));
    scored
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunks_follow_section_headers_and_keep_the_title() {
        let docs = load_chunked(Path::new("data/documents")).unwrap();
        assert_eq!(docs.len(), 35);
        let faq: Vec<_> = docs.iter().filter(|d| d.source == "faq.txt").collect();
        assert_eq!(faq.len(), 9);
        assert!(faq.iter().all(|d| d.content.starts_with("The Wandering Kettle")));
        assert!(docs.iter().any(|d| d.content.contains("ANIMALS") && d.content.contains("terrace")));
    }

    #[test]
    fn keyword_search_matches_words_not_meaning() {
        let docs = load_whole(Path::new("data/documents")).unwrap();
        let hit = keyword_search(&docs, "Do you have wireless internet?");
        assert_eq!(docs[hit[0].0].source, "faq.txt");
        assert!(keyword_search(&docs, "zzzz qqqq").is_empty());
    }
}
