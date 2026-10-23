#!/usr/bin/env node

/**
 * ⚡ flash-rag
 * Sub-15ms Local Playbook Retrieval & Incremental Indexer for AI Coding Agents.
 * Uses native SQLite FTS5 with BM25 ranking. Zero external dependencies.
 * 
 * MIT License © 2026 Gabriel Toledo
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

function resolveDbPath(customPath) {
  if (customPath) return path.resolve(customPath);
  if (fs.existsSync('./flash-rag.config.json')) {
    try {
      const cfg = JSON.parse(fs.readFileSync('./flash-rag.config.json', 'utf8'));
      if (cfg.databasePath) return path.resolve(cfg.databasePath);
    } catch {}
  }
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

  // Extract first H1 header if no frontmatter title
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

function getAllMarkdownFiles(dir) {
  const results = [];
  if (!fs.existsSync(dir)) return results;

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['.git', 'node_modules', '.worktrees', 'dist'].includes(entry.name)) {
        results.push(...getAllMarkdownFiles(fullPath));
      }
    } else if (/\.(md|markdown)$/i.test(entry.name)) {
      results.push(fullPath);
    }
  }
  return results;
}

export function syncKnowledge(targetFolder, dbPath) {
  const startTime = performance.now();
  const db = initDb(dbPath);
  const resolvedTarget = path.resolve(targetFolder || './examples/playbooks');

  if (!fs.existsSync(resolvedTarget)) {
    throw new Error(`Target folder not found: ${resolvedTarget}`);
  }

  const allFiles = getAllMarkdownFiles(resolvedTarget);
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
  db.close();

  return {
    indexed: indexedCount,
    upToDate: upToDateCount,
    pruned: prunedCount,
    total: allFiles.length,
    durationMs,
    dbPath
  };
}

export function searchKnowledge(query, options = {}) {
  const {
    dbPath,
    domain,
    limit = 3,
    json = false
  } = options;

  const startTime = performance.now();
  const db = initDb(dbPath);

  // Clean query for FTS5 syntax safety
  const sanitizedQuery = query
    .replace(/['"():*^]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(term => `"${term}"*`)
    .join(' OR ');

  if (!sanitizedQuery) {
    db.close();
    return { results: [], durationMs: 0 };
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
    sql += ' AND domain LIKE ?';
    params.push(`%${domain}%`);
  }

  sql += ' ORDER BY rank LIMIT ?';
  params.push(limit);

  const rows = db.prepare(sql).all(...params);
  const durationMs = (performance.now() - startTime).toFixed(1);
  db.close();

  return {
    query,
    results: rows,
    count: rows.length,
    durationMs
  };
}

export function getStatus(dbPath) {
  const db = initDb(dbPath);
  const totalDocs = db.prepare('SELECT COUNT(*) as count FROM meta_index').get()?.count || 0;
  const domains = db.prepare('SELECT DISTINCT domain FROM meta_index ORDER BY domain').all().map(r => r.domain);
  const latestSync = db.prepare('SELECT MAX(updated_at) as latest FROM meta_index').get()?.latest || 'Never';

  let dbSizeBytes = 0;
  if (fs.existsSync(dbPath)) {
    dbSizeBytes = fs.statSync(dbPath).size;
  }
  db.close();

  return {
    totalDocuments: totalDocs,
    domains,
    latestSync,
    dbSizeBytes,
    dbSizeKb: (dbSizeBytes / 1024).toFixed(1),
    dbPath
  };
}

import { fileURLToPath } from 'node:url';

// CLI Entrypoint
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const command = args[0] || 'help';

  let dbPath = resolveDbPath();
  let targetFolder = './examples/playbooks';
  let limit = 3;
  let domain = null;
  let jsonOutput = false;

  for (let i = 1; i < args.length; i++) {
    if (args[i] === '--path' && args[i + 1]) targetFolder = args[++i];
    else if (args[i] === '--db' && args[i + 1]) dbPath = path.resolve(args[++i]);
    else if (args[i] === '--limit' && args[i + 1]) limit = parseInt(args[++i], 10);
    else if (args[i] === '--domain' && args[i + 1]) domain = args[++i];
    else if (args[i] === '--json') jsonOutput = true;
  }

  try {
    if (command === 'sync') {
      const res = syncKnowledge(targetFolder, dbPath);
      if (jsonOutput) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`\n⚡ flash-rag: Synchronized in ${res.durationMs}ms`);
        console.log(`   Indexed:    ${res.indexed} modified/new files`);
        console.log(`   Up-to-date: ${res.upToDate} files`);
        if (res.pruned > 0) console.log(`   Pruned:     ${res.pruned} deleted files`);
        console.log(`   Database:   ${res.dbPath}\n`);
      }
    } else if (command === 'search') {
      const query = args[1] && !args[1].startsWith('--') ? args[1] : '';
      if (!query) {
        console.error('Error: Provide a search term. Example: node flash-rag.mjs search "idempotency"');
        process.exit(1);
      }

      const res = searchKnowledge(query, { dbPath, domain, limit, json: jsonOutput });

      if (jsonOutput) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log(`\n⚡ flash-rag: Found ${res.count} result(s) in ${res.durationMs}ms for "${res.query}":\n`);
        if (res.results.length === 0) {
          console.log('   (No playbooks matched your query. Try a broader keyword or run sync)\n');
        } else {
          res.results.forEach((r, idx) => {
            console.log(` [${idx + 1}] ${r.title} (Domain: ${r.domain})`);
            console.log(`     File:    ${r.filepath}`);
            console.log(`     Snippet: ${r.snippet.replace(/\r?\n/g, ' ')}\n`);
          });
        }
      }
    } else if (command === 'status') {
      const res = getStatus(dbPath);
      if (jsonOutput) {
        console.log(JSON.stringify(res, null, 2));
      } else {
        console.log('\n📊 flash-rag Status:');
        console.log(`   Documents:   ${res.totalDocuments} indexed playbooks`);
        console.log(`   Domains:     ${res.domains.join(', ') || 'none'}`);
        console.log(`   Database:    ${res.dbPath} (${res.dbSizeKb} KB)`);
        console.log(`   Latest Sync: ${res.latestSync}\n`);
      }
    } else {
      console.log(`
⚡ flash-rag — Sub-15ms Local Playbook Retrieval & Incremental Indexer

Usage:
  node scripts/flash-rag.mjs sync   [--path <folder>] [--db <file>]
  node scripts/flash-rag.mjs search <query> [--domain <filter>] [--limit <n>] [--json]
  node scripts/flash-rag.mjs status [--db <file>] [--json]

Examples:
  node scripts/flash-rag.mjs sync --path ./examples/playbooks
  node scripts/flash-rag.mjs search "idempotency key"
  node scripts/flash-rag.mjs search "composite index" --domain Database --json
`);
    }
  } catch (err) {
    console.error(`\n❌ Error: ${err.message}\n`);
    process.exit(1);
  }
}
