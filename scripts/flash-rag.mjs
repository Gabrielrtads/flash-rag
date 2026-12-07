#!/usr/bin/env node

/**
 * flash-rag v2.0.0
 * Sub-15ms Local Playbook Retrieval & Incremental Indexer for AI Coding Agents.
 * Zero-dependency SQLite FTS5 + BM25 core with opt-in local Hybrid Search
 * (sqlite-vec + multilingual-e5-large + Reciprocal Rank Fusion).
 *
 * MIT License © 2026 Gabriel Toledo
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const SKIPPED_DIRS = new Set(['.git', 'node_modules', '.worktrees', 'dist', '__pycache__', '.venv']);
const FTS_RESERVED_KEYWORDS = new Set(['AND', 'OR', 'NOT', 'NEAR']);
const DEFAULT_SYNONYMS = {
  rls: ['row', 'level', 'security'],
  idempotency: ['deduplication', 'retry'],
  jwt: ['token', 'session'],
  n1: ['lateral', 'dataloader'],
  pagination: ['cursor', 'offset'],
};

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PYTHON_HYBRID_SCRIPT = path.resolve(__dirname, '../python/flash_rag_vec.py');

export function clampLimit(value, fallback = 3) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(50, Math.trunc(n)));
}

export function escapeLikePattern(value) {
  return String(value).replace(/[\\%_]/g, '\\$&');
}

export function isPathInsideRoot(candidateRealPath, rootRealPath) {
  const normRoot = path.resolve(rootRealPath);
  const normCand = path.resolve(candidateRealPath);
  const a = process.platform === 'win32' ? normCand.toLowerCase() : normCand;
  const b = process.platform === 'win32' ? normRoot.toLowerCase() : normRoot;
  if (a === b) return true;
  const prefix = b.endsWith(path.sep) ? b : `${b}${path.sep}`;
  return a.startsWith(prefix);
}

export function stripFrontmatter(content) {
  if (!content) return '';
  return String(content)
    .replace(/^\ufeff?[ \t]*---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/, '')
    .trim();
}

export function resolveVecDbPath(dbPath, customVecDbPath) {
  if (customVecDbPath) return path.resolve(customVecDbPath);
  const parsed = path.parse(path.resolve(dbPath));
  return path.join(parsed.dir, `${parsed.name}_vec${parsed.ext || '.db'}`);
}

export function sanitizeFtsQuery(query, extraSynonyms = {}) {
  const cleaned = String(query || '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/['"():*^{}[\]+~-]/g, ' ')
    .replace(/\bNEAR\/\d+\b/gi, ' ')
    .trim();

  if (!cleaned) return '';

  const baseTokens = cleaned
    .split(/\s+/)
    .filter((token) => token.length > 0 && !FTS_RESERVED_KEYWORDS.has(token.toUpperCase()));

  if (baseTokens.length === 0) return '';

  const expanded = [];
  const seen = new Set();
  const pushTerm = (term) => {
    const t = String(term || '').trim();
    if (!t || FTS_RESERVED_KEYWORDS.has(t.toUpperCase())) return;
    const key = t.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    expanded.push(t);
  };

  for (const token of baseTokens) {
    pushTerm(token);
    const low = token.toLowerCase();
    const synList = extraSynonyms[low] || DEFAULT_SYNONYMS[low];
    if (Array.isArray(synList)) {
      for (const syn of synList) {
        if (expanded.length >= 16) break;
        pushTerm(syn);
      }
    }
    if (expanded.length >= 16) break;
  }

  return expanded.map((term) => `"${term}"*`).join(' OR ');
}

export function reciprocalRankFusion(
  ftsResults = [],
  vecResults = [],
  { k = 60, limit = 5, ftsWeight = 1.0, vecWeight = 1.0 } = {}
) {
  const safeLimit = clampLimit(limit, 5);
  const scores = new Map();
  const items = new Map();

  const accumulate = (list, weight) => {
    const seen = new Set();
    let rank = 0;
    for (const item of list || []) {
      const key = item.filepath || item.title || '';
      if (!key || seen.has(key)) continue;
      seen.add(key);
      rank += 1;
      scores.set(key, (scores.get(key) || 0) + weight / (k + rank));
      if (!items.has(key)) {
        items.set(key, item);
      }
    }
  };

  accumulate(ftsResults, ftsWeight);
  accumulate(vecResults, vecWeight);

  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, safeLimit)
    .map(([key, score]) => ({
      ...items.get(key),
      rrf_score: Number(score.toFixed(6)),
    }));
}

function loadConfig() {
  if (fs.existsSync('./flash-rag.config.json')) {
    try {
      return JSON.parse(fs.readFileSync('./flash-rag.config.json', 'utf8'));
    } catch {
      return {};
    }
  }
  return {};
}

function resolveDbPath(customPath) {
  if (customPath) return path.resolve(customPath);
  const cfg = loadConfig();
  if (cfg.databasePath) return path.resolve(cfg.databasePath);
  return path.resolve('./flash_rag.db');
}

function initDb(dbPath) {
  const dir = path.dirname(dbPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

  const db = new DatabaseSync(dbPath);

  // Pragmas for ultra-low latency reads
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA synchronous = NORMAL;');
  db.exec('PRAGMA cache_size = -64000;'); // 64MB cache

  db.exec(`
    CREATE TABLE IF NOT EXISTS meta_index (
      filepath TEXT PRIMARY KEY,
      hash TEXT NOT NULL,
      mtime INTEGER NOT NULL,
      title TEXT NOT NULL,
      domain TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS playbooks_fts USING fts5(
      title,
      domain,
      content,
      filepath UNINDEXED,
      tokenize = 'unicode61'
    );
  `);

  return db;
}

function computeHash(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

function parseMarkdownMetadata(content, filePath) {
  let title = path.basename(filePath, path.extname(filePath));
  let domain = 'general';

  // Extract frontmatter if present
  const fmMatch = content.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fmMatch) {
    const lines = fmMatch[1].split(/\r?\n/);
    for (const line of lines) {
      const tMatch = line.match(/^title:\s*["']?([^"']+)["']?/i);
      if (tMatch) title = tMatch[1].trim();
      const dMatch = line.match(/^domain:\s*["']?([^"']+)["']?/i);
      if (dMatch) domain = dMatch[1].trim();
    }
  }

  // Extract first H1 header if present
  const h1Match = content.match(/^#\s+(.+)$/m);
  if (h1Match) {
    title = h1Match[1].replace(/[#*`_~]/g, '').trim();
  }

  // Infer domain from header badge if present (e.g. `> **Domain:** Backend`)
  const domainBadgeMatch = content.match(/>\s*\*\*Domain:\*\*\s*([^\r\n]+)/i);
  if (domainBadgeMatch) {
    domain = domainBadgeMatch[1].trim();
  } else if (domain === 'general') {
    const parentDir = path.basename(path.dirname(filePath));
    if (parentDir && parentDir !== '.' && parentDir !== 'playbooks') {
      domain = parentDir;
    }
  }

  return { title, domain };
}

export function getAllMarkdownFiles(dir, rootRealPath = null) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const rootReal = rootRealPath || fs.realpathSync(dir);
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;

    const fullPath = path.join(dir, entry.name);
    let realTarget;
    try {
      realTarget = fs.realpathSync(fullPath);
    } catch {
      continue;
    }
    if (!isPathInsideRoot(realTarget, rootReal)) continue;

    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name)) {
        results.push(...getAllMarkdownFiles(fullPath, rootReal));
      }
    } else if (entry.isFile() && /\.(md|markdown)$/i.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

export function syncKnowledge(targetFolder, dbPath) {
  const startTime = performance.now();
  const resolvedTarget = path.resolve(targetFolder || './examples/playbooks');

  if (!fs.existsSync(resolvedTarget)) {
    throw new Error(`Target folder not found: ${resolvedTarget}`);
  }

  const rootReal = fs.realpathSync(resolvedTarget);
  const allFiles = getAllMarkdownFiles(resolvedTarget, rootReal);
  const db = initDb(dbPath);

  try {
    const existingMeta = new Map();
    const rows = db.prepare('SELECT filepath, hash, mtime FROM meta_index').all();
    for (const row of rows) {
      existingMeta.set(row.filepath, row);
    }

    const currentFilesSet = new Set();
    let indexedCount = 0;
    let upToDateCount = 0;

    const insertMeta = db.prepare(`
      INSERT INTO meta_index (filepath, hash, mtime, title, domain, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(filepath) DO UPDATE SET
        hash = excluded.hash,
        mtime = excluded.mtime,
        title = excluded.title,
        domain = excluded.domain,
        updated_at = excluded.updated_at
    `);

    const deleteFts = db.prepare('DELETE FROM playbooks_fts WHERE filepath = ?');
    const insertFts = db.prepare('INSERT INTO playbooks_fts (title, domain, content, filepath) VALUES (?, ?, ?, ?)');

    for (const filePath of allFiles) {
      const relPath = path.relative(process.cwd(), filePath).replace(/\\/g, '/');
      currentFilesSet.add(relPath);

      const stats = fs.statSync(filePath);
      const prev = existingMeta.get(relPath);

      if (prev && prev.mtime === stats.mtimeMs) {
        upToDateCount++;
        continue;
      }

      const content = fs.readFileSync(filePath, 'utf8');
      const hash = computeHash(content);

      if (prev && prev.hash === hash) {
        upToDateCount++;
        continue;
      }

      const { title, domain } = parseMarkdownMetadata(content, filePath);

      deleteFts.run(relPath);
      insertFts.run(title, domain, content, relPath);
      insertMeta.run(relPath, hash, stats.mtimeMs, title, domain, new Date().toISOString());

      indexedCount++;
    }

    // Prune deleted files
    let prunedCount = 0;
    const deleteMeta = db.prepare('DELETE FROM meta_index WHERE filepath = ?');
    for (const [oldPath] of existingMeta) {
      if (!currentFilesSet.has(oldPath)) {
        deleteFts.run(oldPath);
        deleteMeta.run(oldPath);
        prunedCount++;
      }
    }

    const durationMs = (performance.now() - startTime).toFixed(1);
    return {
      indexed: indexedCount,
      upToDate: upToDateCount,
      pruned: prunedCount,
      total: allFiles.length,
      durationMs,
      dbPath,
    };
  } finally {
    db.close();
  }
}

export function searchKnowledge(query, options = {}) {
  const { dbPath, domain, limit = 3 } = options;
  const safeLimit = clampLimit(limit, 3);
  const startTime = performance.now();
  const db = initDb(dbPath);

  try {
    const cfg = loadConfig();
    const sanitizedQuery = sanitizeFtsQuery(query, cfg.synonyms || {});

    if (!sanitizedQuery) {
      return { query, results: [], count: 0, durationMs: '0.0', mode: 'fts5' };
    }

    let sql = `
      SELECT 
        title,
        domain,
        filepath,
        snippet(playbooks_fts, 2, '>>>', '<<<', '...', 24) AS snippet,
        bm25(playbooks_fts) AS rank
      FROM playbooks_fts
      WHERE playbooks_fts MATCH ?
    `;

    const params = [sanitizedQuery];

    if (domain) {
      sql += " AND domain LIKE ? ESCAPE '\\'";
      params.push(`%${escapeLikePattern(domain)}%`);
    }

    sql += ' ORDER BY rank LIMIT ?';
    params.push(safeLimit);

    const rows = db.prepare(sql).all(...params);
    const durationMs = (performance.now() - startTime).toFixed(1);

    return {
      query,
      results: rows,
      count: rows.length,
      durationMs,
      mode: 'fts5',
    };
  } finally {
    db.close();
  }
}

export function getStatus(dbPath) {
  const db = initDb(dbPath);
  try {
    const totalDocs = db.prepare('SELECT COUNT(*) as count FROM meta_index').get()?.count || 0;
    const domains = db.prepare('SELECT DISTINCT domain FROM meta_index ORDER BY domain').all().map((r) => r.domain);
    const latestSync = db.prepare('SELECT MAX(updated_at) as latest FROM meta_index').get()?.latest || 'Never';

    let dbSizeBytes = 0;
    if (fs.existsSync(dbPath)) {
      dbSizeBytes = fs.statSync(dbPath).size;
    }

    return {
      totalDocuments: totalDocs,
      domains,
      latestSync,
      dbSizeBytes,
      dbSizeKb: (dbSizeBytes / 1024).toFixed(1),
      dbPath,
    };
  } finally {
    db.close();
  }
}

export function runPythonVec(
  command,
  args = [],
  { pythonBin = 'python', timeoutMs = 120000, stdinJson = null } = {}
) {
  if (!fs.existsSync(PYTHON_HYBRID_SCRIPT)) {
    return { ok: false, fallback: true, reason: `Hybrid script not found: ${PYTHON_HYBRID_SCRIPT}` };
  }
  try {
    const stdout = execFileSync(pythonBin, [PYTHON_HYBRID_SCRIPT, command, ...args], {
      encoding: 'utf8',
      timeout: timeoutMs,
      windowsHide: true,
      input: stdinJson !== null ? JSON.stringify(stdinJson) : undefined,
      stdio: [stdinJson !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, data: JSON.parse(stdout) };
  } catch (err) {
    const detail = err.stderr ? String(err.stderr).trim() : err.message;
    return { ok: false, fallback: true, reason: detail };
  }
}

export function syncHybrid(targetFolder, dbPath, options = {}) {
  const ftsRes = syncKnowledge(targetFolder, dbPath);
  const vecDbPath = resolveVecDbPath(dbPath, options.vecDbPath);
  const vecRun = runPythonVec(
    'sync',
    ['--db', path.resolve(dbPath), '--vec-db', vecDbPath],
    options
  );

  if (!vecRun.ok) {
    console.error(`[flash-rag] Hybrid vector sync unavailable, keeping FTS5 only: ${vecRun.reason}`);
    return { ...ftsRes, hybrid: false, mode: 'fts5-fallback', vectorWarning: vecRun.reason };
  }
  return { ...ftsRes, hybrid: true, mode: 'hybrid', vecDbPath, vector: vecRun.data };
}

export function searchHybrid(query, options = {}) {
  const { dbPath, vecDbPath: customVecDb, domain, limit = 3, rerank = false } = options;
  const safeLimit = clampLimit(limit, 3);
  const vecDbPath = resolveVecDbPath(dbPath, customVecDb);
  const candidatePool = clampLimit(Math.max(safeLimit * 4, 20), 20);

  const vecArgs = [
    '--db',
    path.resolve(dbPath),
    '--vec-db',
    vecDbPath,
    '--query',
    String(query || ''),
    '--limit',
    String(candidatePool),
  ];
  if (domain) vecArgs.push('--domain', String(domain));

  const vecRun = runPythonVec('search', vecArgs, options);
  if (!vecRun.ok) {
    console.error(`[flash-rag] Hybrid vector search unavailable, falling back to FTS5: ${vecRun.reason}`);
    const fallback = searchKnowledge(query, { dbPath, domain, limit: safeLimit });
    return { ...fallback, hybrid: false, mode: 'fts5-fallback', vectorWarning: vecRun.reason };
  }

  const startTime = performance.now();
  const ftsRes = searchKnowledge(query, { dbPath, domain, limit: candidatePool });
  const vecResults = Array.isArray(vecRun.data?.results) ? vecRun.data.results : [];
  let fused = reciprocalRankFusion(ftsRes.results, vecResults, {
    limit: rerank ? candidatePool : safeLimit,
  });

  let mode = 'hybrid-rrf';
  if (rerank && fused.length > 0) {
    const rerankRun = runPythonVec('rerank', ['--limit', String(safeLimit)], {
      ...options,
      stdinJson: { query: String(query || ''), candidates: fused },
    });
    if (rerankRun.ok && Array.isArray(rerankRun.data?.results)) {
      fused = rerankRun.data.results;
      mode = 'hybrid-rrf-rerank';
    } else {
      fused = fused.slice(0, safeLimit);
    }
  } else {
    fused = fused.slice(0, safeLimit);
  }

  const durationMs = (performance.now() - startTime).toFixed(1);
  return {
    query,
    results: fused,
    count: fused.length,
    durationMs,
    hybrid: true,
    mode,
  };
}

// CLI Entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const args = process.argv.slice(2);
  const command = args[0] || 'help';

  let dbPath = resolveDbPath();
  let vecDbPath = null;
  let targetFolder = './examples/playbooks';
  let limit = 3;
  let domain = null;
  let jsonOutput = false;
  let hybrid = false;
  let rerank = false;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--path' && args[i + 1]) targetFolder = args[++i];
    else if (args[i] === '--db' && args[i + 1]) dbPath = path.resolve(args[++i]);
    else if (args[i] === '--vec-db' && args[i + 1]) vecDbPath = path.resolve(args[++i]);
    else if (args[i] === '--limit' && args[i + 1]) limit = clampLimit(args[++i], 3);
    else if (args[i] === '--domain' && args[i + 1]) domain = args[++i];
    else if (args[i] === '--json') jsonOutput = true;
    else if (args[i] === '--hybrid') hybrid = true;
    else if (args[i] === '--rerank') rerank = true;
  }

  try {
    if (command === 'sync') {
      const res = hybrid ? syncHybrid(targetFolder, dbPath, { vecDbPath }) : syncKnowledge(targetFolder, dbPath);
      if (jsonOutput) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`\n⚡ flash-rag: Synchronized in ${res.durationMs}ms (${res.mode || 'fts5'})`);
        console.log(`   Indexed:    ${res.indexed} modified/new files`);
        console.log(`   Up-to-date: ${res.upToDate} files`);
        if (res.pruned > 0) console.log(`   Pruned:     ${res.pruned} deleted files`);
        if (res.vector) {
          console.log(
            `   Vectors:    +${res.vector.added} added, ${res.vector.updated} updated, ${res.vector.unchanged} unchanged`
          );
        }
        console.log(`   Database:   ${res.dbPath}\n`);
      }
    } else if (command === 'search') {
      const query = args[1] && !args[1].startsWith('--') ? args[1] : '';
      if (!query) {
        console.error('Error: Provide a search term. Example: node scripts/flash-rag.mjs search "idempotency"');
        process.exit(1);
      }

      const res = hybrid
        ? searchHybrid(query, { dbPath, vecDbPath, domain, limit, rerank })
        : searchKnowledge(query, { dbPath, domain, limit });

      if (jsonOutput) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`\n⚡ flash-rag (${res.mode}): Found ${res.count} result(s) in ${res.durationMs}ms for "${res.query}":\n`);
        if (res.results.length === 0) {
          console.log('   (No playbooks matched your query. Try a broader keyword or run sync)\n');
        } else {
          res.results.forEach((r, idx) => {
            console.log(` [${idx + 1}] ${r.title} (Domain: ${r.domain})`);
            console.log(`     File:    ${r.filepath}`);
            console.log(`     Snippet: ${String(r.snippet || '').replace(/\r?\n/g, ' ')}\n`);
          });
        }
      }
    } else if (command === 'status') {
      const res = getStatus(dbPath);
      const resolvedVec = resolveVecDbPath(dbPath, vecDbPath);
      if (fs.existsSync(resolvedVec)) {
        const vecRes = runPythonVec('status', ['--vec-db', resolvedVec]);
        if (vecRes.ok) res.vector = vecRes.data;
      }
      if (jsonOutput) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log('\n📊 flash-rag Status:');
        console.log(`   Documents:   ${res.totalDocuments} indexed playbooks`);
        console.log(`   Domains:     ${res.domains.join(', ') || 'none'}`);
        console.log(`   Database:    ${res.dbPath} (${res.dbSizeKb} KB)`);
        if (res.vector) {
          console.log(`   Vectors:     ${res.vector.totalVectors} (${res.vector.model})`);
        }
        console.log(`   Latest Sync: ${res.latestSync}\n`);
      }
    } else {
      console.log(`
⚡ flash-rag v2.0.0 — Sub-15ms FTS5 Core + Opt-In Hybrid Search

Usage:
  node scripts/flash-rag.mjs sync   [--path <folder>] [--db <file>] [--hybrid] [--vec-db <file>] [--json]
  node scripts/flash-rag.mjs search <query> [--domain <filter>] [--limit <n>] [--hybrid] [--rerank] [--json]
  node scripts/flash-rag.mjs status [--db <file>] [--vec-db <file>] [--json]

Examples:
  node scripts/flash-rag.mjs sync --path ./examples/playbooks
  node scripts/flash-rag.mjs search "idempotency key"
  node scripts/flash-rag.mjs sync --path ./examples/playbooks --hybrid
  node scripts/flash-rag.mjs search "how to prevent duplicate charges" --hybrid --rerank
`);
    }
  } catch (err) {
    console.error(`\n❌ Error: ${err.message}\n`);
    process.exit(1);
  }
}
