//! Part A: the RAG retrieval pipeline, measured.
//!
//! 1. load the 7 café documents, embed them (Gemini), store them in Qdrant (`cafe_whole`)
//! 2. answer 10 labelled test questions with top-3 similarity search
//! 3. semantic search vs a keyword baseline on paraphrased questions
//! 4. improvement: section-level chunking with metadata (`cafe_chunked`), before vs after
//! 5. top-K tuning (section recall at k = 1, 3, 5)
//! 6. metadata filtering (restrict a search to one document)

use anyhow::Result;
use std::path::Path;
use wandering_kettle::{config, documents, embedding, store};

/// (question, document that answers it, section that answers it)
const LABELLED: [(&str, &str, &str); 10] = [
    ("What coffee drinks do you serve and how much do they cost?", "menu_drinks.txt", "ESPRESSO BAR"),
    ("Can I bring my dog to the café?", "faq.txt", "ANIMALS"),
    ("What are your opening hours on weekends?", "hours_access.txt", "WHEN WE ARE OPEN"),
    ("Do you have dairy-free options?", "allergens.txt", "WITHOUT MILK"),
    ("Who is the owner and how did the café start?", "story.txt", "THE OWNER"),
    ("Is there wifi?", "faq.txt", "IS THERE WIRELESS INTERNET?"),
    ("Where can I lock my bike?", "hours_access.txt", "PARKING AND BICYCLES"),
    ("What should staff do before the café opens?", "staff_handbook.txt", "OPENING"),
    ("Do you sell sandwiches?", "menu_food.txt", "SANDWICHES"),
    ("Can I pay by card?", "faq.txt", "PAYMENT"),
];

/// Paraphrases that share few or no words with the answer's text.
const PARAPHRASES: [(&str, &str); 6] = [
    ("I need something without milk for my lactose intolerant friend", "allergens.txt"),
    ("Is it okay to bring my pup along?", "faq.txt"),
    ("Who founded this place?", "story.txt"),
    ("Can I get online while I study?", "faq.txt"),
    ("Something sweet to go with my latte?", "menu_food.txt"),
    ("Do you take bookings for a table?", "faq.txt"),
];

/// The section header of a chunk (its first line after the document title).
fn section_of(chunk: &str) -> String {
    chunk.lines().map(str::trim).filter(|l| !l.is_empty()).nth(1).unwrap_or("").to_string()
}

fn pct(n: usize, d: usize) -> String {
    format!("{n}/{d} ({:.0}%)", 100.0 * n as f64 / d.max(1) as f64)
}

#[tokio::main]
async fn main() -> Result<()> {
    config::load_env();
    let (qdrant, dir) = (config::qdrant_url(), config::data_dir());
    let data_dir = Path::new(&dir);
    println!("=== Part A: RAG Pipeline — The Wandering Kettle ===\n");

    // ── 1. Load, embed, store ──
    println!("[1/6] Loading documents (whole-document mode)...");
    let whole = documents::load_whole(data_dir)?;
    for d in &whole {
        println!("  - {} ({} chars)", d.source, d.content.chars().count());
    }
    println!("\n  Embedding with Gemini {} ({} dimensions) and storing in Qdrant (cafe_whole, cosine)...", embedding::MODEL, embedding::DIMENSION);
    let texts: Vec<&str> = whole.iter().map(|d| d.content.as_str()).collect();
    let vectors = embedding::embed(&texts).await?;
    let vs = store::VectorStore::connect(&qdrant).await?;
    vs.create_collection("cafe_whole", embedding::DIMENSION).await?;
    vs.upsert("cafe_whole", &whole, vectors).await?;
    println!("  Upserted {} points\n", whole.len());

    // All query embeddings in one batch call.
    let questions: Vec<&str> = LABELLED.iter().map(|l| l.0).chain(PARAPHRASES.iter().map(|p| p.0)).collect();
    let qv = embedding::embed(&questions).await?;
    let (lab_v, para_v) = qv.split_at(LABELLED.len());

    // ── 2. Test questions, top-3 ──
    println!("[2/6] Retrieval on {} test questions (whole documents, top-3)\n", LABELLED.len());
    let mut whole_top1 = 0;
    let mut whole_ctx = 0usize;
    let mut whole_score = 0.0f32;
    for ((q, want, _), v) in LABELLED.iter().zip(lab_v) {
        let res = vs.search("cafe_whole", v.clone(), 3).await?;
        let ok = res.first().is_some_and(|r| r.source == *want);
        whole_top1 += ok as usize;
        whole_ctx += res.iter().map(|r| r.content.chars().count()).sum::<usize>();
        whole_score += res.first().map(|r| r.score).unwrap_or(0.0);
        println!("  {} \"{q}\"  (expected {want})", if ok { "✓" } else { "✗" });
        for (j, r) in res.iter().enumerate() {
            println!("      #{} [{:.4}] {}", j + 1, r.score, r.source);
        }
    }
    println!("\n  Top-1 document correct: {}\n", pct(whole_top1, LABELLED.len()));

    // ── 3. Semantic vs keyword ──
    println!("[3/6] Semantic search vs keyword matching (paraphrased questions)\n");
    println!("  Keyword baseline: count of the question's content words in each document (no synonyms).\n");
    let (mut kw_ok, mut sem_ok) = (0, 0);
    let mut sem_only: Vec<&str> = Vec::new();
    for ((q, want), v) in PARAPHRASES.iter().zip(para_v) {
        let kw = documents::keyword_search(&whole, q);
        let kw_top = kw.first().map(|(i, s)| format!("{} ({} matches)", whole[*i].source, s)).unwrap_or_else(|| "no match".into());
        let kw_hit = kw.first().is_some_and(|(i, _)| whole[*i].source == *want);
        let sem = vs.search("cafe_whole", v.clone(), 1).await?;
        let sem_hit = sem.first().is_some_and(|r| r.source == *want);
        kw_ok += kw_hit as usize;
        sem_ok += sem_hit as usize;
        if sem_hit && !kw_hit {
            sem_only.push(q);
        }
        println!("  \"{q}\"  (expected {want})");
        println!("      keyword : {} {kw_top}   words used: {:?}", if kw_hit { "✓" } else { "✗" }, documents::keywords(q));
        println!("      semantic: {} {} [{:.4}]", if sem_hit { "✓" } else { "✗" }, sem.first().map(|r| r.source.as_str()).unwrap_or("-"), sem.first().map(|r| r.score).unwrap_or(0.0));
    }
    println!("\n  Correct document: keyword {}  ·  semantic {}", pct(kw_ok, PARAPHRASES.len()), pct(sem_ok, PARAPHRASES.len()));
    println!("  Found only by meaning (no shared words): {:?}", sem_only);
    println!("  Keywords need the document's own words; embeddings compare meaning. Whole-file");
    println!("  vectors blur many topics together, which step 4 fixes.\n");

    // ── 4. Chunking with metadata ──
    println!("[4/6] Improvement: section-level chunking with metadata\n");
    let chunks = documents::load_chunked(data_dir)?;
    println!("  Split {} documents into {} chunks, one per section (payload: source, chunk_index, doc_id, content)", whole.len(), chunks.len());
    let ctexts: Vec<&str> = chunks.iter().map(|d| d.content.as_str()).collect();
    let cvec = embedding::embed(&ctexts).await?;
    vs.create_collection("cafe_chunked", embedding::DIMENSION).await?;
    vs.upsert("cafe_chunked", &chunks, cvec).await?;
    println!("  Stored {} chunks in Qdrant (cafe_chunked)\n", chunks.len());

    println!("  Before (whole) vs after (chunked), top-1 per question:\n");
    let (mut ch_doc, mut ch_sec, mut ch_ctx, mut ch_score) = (0, 0, 0usize, 0.0f32);
    let mut recall = [0usize; 3]; // section found within top 1, 3, 5
    let mut on_topic = [0usize; 3]; // chunks within top 1, 3, 5 that come from the right document
    for ((q, want, sec), v) in LABELLED.iter().zip(lab_v) {
        let w = vs.search("cafe_whole", v.clone(), 1).await?;
        let c = vs.search("cafe_chunked", v.clone(), 5).await?;
        let top = c.first();
        let doc_ok = top.is_some_and(|r| r.source == *want);
        let sec_ok = top.is_some_and(|r| r.source == *want && section_of(&r.content) == *sec);
        ch_doc += doc_ok as usize;
        ch_sec += sec_ok as usize;
        ch_ctx += c.iter().take(3).map(|r| r.content.chars().count()).sum::<usize>();
        ch_score += top.map(|r| r.score).unwrap_or(0.0);
        for (k, n) in [1usize, 3, 5].iter().enumerate() {
            if c.iter().take(*n).any(|r| r.source == *want && section_of(&r.content) == *sec) {
                recall[k] += 1;
            }
            on_topic[k] += c.iter().take(*n).filter(|r| r.source == *want).count();
        }
        println!("  \"{q}\"");
        if let Some(r) = w.first() {
            println!("      WHOLE:   [{:.4}] {} (whole file, {} chars)", r.score, r.source, r.content.chars().count());
        }
        if let Some(r) = top {
            println!("      CHUNKED: [{:.4}] {} › {} ({} chars) {}", r.score, r.source, section_of(&r.content), r.content.chars().count(), if sec_ok { "✓ right section" } else { "✗" });
        }
    }
    let n = LABELLED.len();
    println!("\n  ┌──────────────────────────────────────┬───────────────┬───────────────┐");
    println!("  │ metric                               │ whole docs    │ chunked       │");
    println!("  ├──────────────────────────────────────┼───────────────┼───────────────┤");
    println!("  │ top-1 right document                 │ {:<13} │ {:<13} │", pct(whole_top1, n), pct(ch_doc, n));
    println!("  │ top-1 right section                  │ {:<13} │ {:<13} │", "n/a (file)", pct(ch_sec, n));
    println!("  │ mean top-1 similarity                │ {:<13.4} │ {:<13.4} │", whole_score / n as f32, ch_score / n as f32);
    println!("  │ context sent to the LLM (top-3, avg) │ {:<13} │ {:<13} │", format!("{} chars", whole_ctx / n), format!("{} chars", ch_ctx / n));
    println!("  └──────────────────────────────────────┴───────────────┴───────────────┘");
    println!("  Chunking points the LLM at the exact section and sends far less unrelated text.\n");
    let mut para_ch = 0;
    println!("  The paraphrased questions from step 3, on chunks:");
    for ((q, want), v) in PARAPHRASES.iter().zip(para_v) {
        let c = vs.search("cafe_chunked", v.clone(), 1).await?;
        let ok = c.first().is_some_and(|r| r.source == *want);
        para_ch += ok as usize;
        if let Some(r) = c.first() {
            println!("      {} \"{q}\" → {} › {} [{:.4}]", if ok { "✓" } else { "✗" }, r.source, section_of(&r.content), r.score);
        }
    }
    println!("  Paraphrases, right document: keyword {} · semantic whole {} · semantic chunked {}\n", pct(kw_ok, PARAPHRASES.len()), pct(sem_ok, PARAPHRASES.len()), pct(para_ch, PARAPHRASES.len()));

    // ── 5. Top-K ──
    println!("[5/6] Top-K tuning on the chunked collection (is the right section retrieved?)\n");
    println!("  k   right section found   chunks from the right document   context chars (avg)");
    for (k, kk) in [1usize, 3, 5].iter().enumerate() {
        println!("  {kk}   {:<21} {:<32} ~{}", pct(recall[k], n), pct(on_topic[k], n * kk), (ch_ctx / n) * kk / 3);
    }
    println!("  On these questions k=1 already finds every right section; a bigger k only adds");
    println!("  chunks from other sections (lower precision, more tokens). k=3 is kept as a margin for");
    println!("  multi-part questions, and Part C drops weak matches with a relevance floor.\n");

    // ── 6. Metadata filtering ──
    println!("[6/6] Metadata filtering (Qdrant payload filter on `source`)\n");
    let fq = "How much does the almond croissant cost?";
    let fv = embedding::embed(&[fq]).await?.remove(0);
    let open = vs.search("cafe_chunked", fv.clone(), 3).await?;
    let filtered = vs.search_filtered("cafe_chunked", fv, 3, Some("menu_food.txt")).await?;
    println!("  \"{fq}\"");
    println!("      no filter          : {}", open.iter().map(|r| format!("{} › {} [{:.3}]", r.source, section_of(&r.content), r.score)).collect::<Vec<_>>().join(" · "));
    println!("      source=menu_food.txt: {}", filtered.iter().map(|r| format!("{} › {} [{:.3}]", r.source, section_of(&r.content), r.score)).collect::<Vec<_>>().join(" · "));
    println!("  When the app knows the question is about prices, a filter on the payload keeps only");
    println!("  menu chunks, however strongly other documents mention the same item.\n");

    println!("=== Part A complete ===");
    Ok(())
}
