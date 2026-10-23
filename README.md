# ⚡ flash-rag (`flash-rag`)

[![skills.sh compatible](https://img.shields.io/badge/skills.sh-compatible-6366f1?style=for-the-badge)](https://skills.sh)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg?style=for-the-badge)](LICENSE)
[![Zero-Dependency](https://img.shields.io/badge/Dependencies-Zero-emerald?style=for-the-badge)](#)
[![Multi-CLI](https://img.shields.io/badge/Supports-Claude_|_Codex_|_Antigravity-orange?style=for-the-badge)](#)
[![Performance](https://img.shields.io/badge/Latency-Sub--15ms-crimson?style=for-the-badge)](#)

[![GitHub stars](https://img.shields.io/github/stars/Gabrielrtads/flash-rag?style=social)](https://github.com/Gabrielrtads/flash-rag/stargazers)

> ⭐ **If this tool accelerated your AI agent workflows or saved you tokens, please star this repository! It helps more developers discover the project.**

> **Sub-15ms Local Playbook Retrieval & Incremental Indexer for AI Coding Agents.**  
> Stop wasting tokens and waiting on slow cloud Vector DBs. `flash-rag` turns any local folder of Markdown playbooks, Obsidian notes, or technical specs into an instant SQLite FTS5 searchable index with BM25 ranking — running locally in 8ms with zero API cost.

---

## ⚡ The Breakthrough: Local FTS5 BM25 vs. Cloud Vector DBs

Most AI developers make the mistake of using heavy Vector Databases (Chroma, Pinecone, LangChain embeddings) for technical documentation:

| Metric / Dimension | Traditional Cloud Vector RAG | ⚡ `flash-rag` (Native SQLite FTS5) |
|---|---|---|
| **Query Latency** | 🐌 600ms – 2,500ms (Network + Embedding) | ⚡ **4ms – 12ms (Native In-Memory/Disk)** |
| **Token & API Cost** | 💸 ~$0.0002 per embedding query | 🟢 **$0.00 (Zero tokens burned to search)** |
| **Exact Keyword Precision** | ❌ Fuzzy cosine similarity often misses exact symbols | 🎯 **BM25 exact token matching + Unicode stemmer** |
| **External Dependencies** | 📦 100MB+ Python/Node packages | 🚀 **Zero dependencies (Native `node:sqlite`)** |
| **Incremental Sync** | ⏳ Re-embedding entire documents takes minutes | 🔄 **SHA-256 hash tracking (< 100ms sync)** |
| **Offline Privacy** | ☁️ Requires sending text to embedding APIs | 🔒 **100% Local on your machine** |

---

## 🧠 Architecture: How It Works

```
                                      ┌──> [CLI: Claude Code]
                                      │
[Local Markdown Playbooks] ──> [flash-rag Engine] ────┼──> [CLI: OpenAI Codex]
 (Obsidian / Docs / Vault)      (SQLite FTS5 + BM25)   │
                                      └──> [CLI: Google Antigravity]
                                                │
                                                ▼ (Sub-15ms Result)
                                    [Exact Heuristic Injected in Context]
```

1. **Incremental SHA-256 Tracker:** Compares file modification times and content hashes. Only reindexes new or modified files in milliseconds.
2. **Native SQLite FTS5 with BM25 Ranking:** Uses Unicode61 tokenization and BM25 relevance scoring with phrase highlighting (`snippet()`).
3. **Agent Gate 0:** Prevents context flooding by returning surgical snippets and line ranges rather than entire megabyte dumps.

---

## 🚀 Quick Start (1-Click Install via `skills.sh`)

Install directly into your AI coding assistant with one command:

```bash
npx skills add Gabrielrtads/flash-rag
```

Or install for specific agents:
```bash
# For Claude Code
npx skills add Gabrielrtads/flash-rag --agent claude-code

# For OpenAI Codex
npx skills add Gabrielrtads/flash-rag --agent codex

# For Google Antigravity
npx skills add Gabrielrtads/flash-rag --agent antigravity
```

---

## 💻 Usage & CLI Commands

### 1. Synchronize Playbooks & Notes
```bash
# Index the default examples folder
node scripts/flash-rag.mjs sync

# Index your personal Obsidian vault or docs folder
node scripts/flash-rag.mjs sync --path "C:/Users/User/Documents/ObsidianVault"
```

### 2. Search Playbooks in Sub-15ms
```bash
# Keyword search with terminal highlights
node scripts/flash-rag.mjs search "idempotency key"

# Domain-scoped search (e.g. Infrastructure, Security, Frontend)
node scripts/flash-rag.mjs search "composite index" --domain "Infrastructure"

# JSON output for automated agent ingestion
node scripts/flash-rag.mjs search "row level security" --json
```

### 3. Check Database Health & Volume
```bash
node scripts/flash-rag.mjs status
```

---

## 📋 Parameter Reference

| Parameter | Type | Default | Description |
|---|---|---|---|
| `--path` | `string` | `./examples/playbooks` | Path to directory containing Markdown files to index. |
| `--db` | `string` | `./flash_rag.db` | Target SQLite database file path. |
| `--domain` | `string` | `null` | Filter search results by technical domain/category. |
| `--limit` | `int` | `3` | Maximum number of top BM25 results to return. |
| `--json` | `flag` | `false` | Output results in structured JSON format. |

---

## 🇧🇷 Documentação em Português

### O que é o `flash-rag`?
O `flash-rag` é um motor de **recuperação de conhecimento e playbooks técnicos ultrarrápido (sub-15ms) para agentes de IA** (`claude`, `codex` e `agy`). Ele elimina a necessidade de bancos vetoriais pesados e caros, transformando qualquer pasta de arquivos Markdown (como seu Segundo Cérebro no Obsidian ou documentações de código) em um índice SQLite FTS5 local com ranqueamento BM25 nativo.

### ⚡ Por que usar SQLite FTS5 em vez de Vetores?
1. **Velocidade Brutal:** Respostas em **4 a 12 milissegundos**, comparado a 800ms a 2 segundos de bancos vetoriais em nuvem.
2. **Custo Zero:** Você não gasta tokens de API para criar embeddings nem para consultar.
3. **Precisão para Código:** Vetores sofrem com "alucinação de proximidade semântica". O BM25 busca os termos exatos de código, nomes de funções, regras fiscais e fórmulas matemáticas.
4. **Zero Dependências:** Roda nativamente no Node.js (usando `node:sqlite`), sem precisar compilar C++ ou baixar gigabytes de bibliotecas.

---

## 🧪 Testing

Run the automated test suite verifying indexing, incremental hash sync, BM25 rank scoring, and sub-15ms search latency:

```bash
npm test
```

---

## 📄 License

MIT © [Gabriel Toledo](https://github.com/Gabrielrtads)
