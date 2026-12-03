//! Settings shared by every binary: read from `.env` (if present) and the environment.

/// Loads `.env` from the working directory. Variables already set in the shell win.
pub fn load_env() {
    let _ = dotenvy::dotenv();
}

/// Qdrant's gRPC address (the Rust client's port). Default: the docker-compose service.
pub fn qdrant_url() -> String {
    std::env::var("QDRANT_URL").unwrap_or_else(|_| "http://localhost:6334".into())
}

/// Folder with the café's `.txt` documents.
pub fn data_dir() -> String {
    std::env::var("DATA_DIR").unwrap_or_else(|_| "data/documents".into())
}
