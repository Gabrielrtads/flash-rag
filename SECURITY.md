# Security Model & Threat Boundaries (`flash-rag`)

`flash-rag` is designed to index and query untrusted or third-party Markdown repositories locally while protecting the host filesystem, SQLite databases, and calling AI agents.

## Trust Boundaries & Controls

### 1. Filesystem Indexing (`sync`)
- **Threat:** Symlink traversal or directory escape inside cloned repositories (`ln -s /etc/passwd leak.md`).
- **Control (`scripts/flash-rag.mjs`):** `getAllMarkdownFiles` skips all symbolic links (`entry.isSymbolicLink()`) and verifies via `fs.realpathSync` + `isPathInsideRoot` that every indexed directory and Markdown file stays strictly inside the resolved target root.

### 2. SQLite & FTS5 Query Handling (`search`)
- **Threat:** Malformed FTS5 boolean/proximity syntax causing crashes, SQL `LIKE` wildcard abuse in `--domain`, or unbounded result flooding.
- **Controls:**
  - All SQL statements use parameterized bindings (`?`).
  - `sanitizeFtsQuery` strips ASCII control characters (`0x00–0x1F`, `0x7F`), FTS5 operators (`"`, `'`, `(`, `)`, `*`, `^`, `:`, `{`, `}`), and standalone reserved boolean keywords (`AND`, `OR`, `NOT`, `NEAR`).
  - `--domain` escapes `\`, `%`, and `_` via `escapeLikePattern` with explicit `ESCAPE '\'`.
  - `--limit` is clamped deterministically to `1..50` in both Node.js (`clampLimit`) and Python (`clamp_limit`).

### 3. Subprocess & Model Isolation (`--hybrid` / `--rerank`)
- **Threat:** Command injection via query strings, paths, or large model payloads; unsafe `pickle` deserialization in ML weights.
- **Controls:**
  - Node.js invokes `python/flash_rag_vec.py` strictly with `child_process.execFileSync` (never `shell: true`) using an argument array and a pinned script path resolved from `import.meta.url`.
  - Reranking candidates are passed via bounded stdin JSON (`MAX_STDIN_BYTES = 4 MiB`), never shell interpolation.
  - Embeddings (`intfloat/multilingual-e5-large`) and reranking (`jinaai/jina-reranker-v2-base-multilingual`) execute locally via ONNX Runtime (`fastembed`) without `pickle` or `torch.load`.
  - `sqlite3` extension loading (`conn.enable_load_extension(True)`) is enabled solely to load `sqlite_vec` and immediately disabled afterwards (`conn.enable_load_extension(False)`).
  - Read-only `--hybrid` search verifies `vec_config` compatibility without executing `DROP TABLE` if schema migration is needed.

## Reporting Security Issues

If you discover a vulnerability in `flash-rag`, please open a GitHub Security Advisory on `Gabrielrtads/flash-rag` or avoid posting exploit payloads targeting live third-party vaults in public issues.
