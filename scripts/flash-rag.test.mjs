import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  clampLimit,
  escapeLikePattern,
  getAllMarkdownFiles,
  getStatus,
  isPathInsideRoot,
  reciprocalRankFusion,
  sanitizeFtsQuery,
  searchHybrid,
  searchKnowledge,
  stripFrontmatter,
  syncHybrid,
  syncKnowledge,
} from './flash-rag.mjs';

const TEST_DB = path.resolve('./test_flash_rag.db');
const PLAYBOOKS_DIR = path.resolve('./examples/playbooks');

test.before(() => {
  if (fs.existsSync(TEST_DB)) fs.unlinkSync(TEST_DB);
});

test.after(() => {
  for (const suffix of ['', '-wal', '-shm']) {
    if (fs.existsSync(TEST_DB + suffix)) fs.unlinkSync(TEST_DB + suffix);
  }
});

test('1. Sincronização inicial indexa todos os playbooks em FTS5', () => {
  const res = syncKnowledge(PLAYBOOKS_DIR, TEST_DB);
  assert.ok(res.indexed >= 3, 'Deve indexar pelo menos 3 playbooks de exemplo');
  assert.equal(res.upToDate, 0, 'Primeira sincronização não deve ter arquivos já atualizados');
  assert.ok(parseFloat(res.durationMs) < 500, 'Indexação deve durar menos de 500ms');

  const status = getStatus(TEST_DB);
  assert.equal(status.totalDocuments, res.indexed);
  assert.ok(status.domains.length >= 2, 'Deve identificar múltiplos domínios');
});

test('2. Sincronização incremental inteligente não reprocessa arquivos inalterados', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);
  const secondSync = syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  assert.equal(secondSync.indexed, 0, 'Nenhum arquivo deve ser reindexado');
  assert.ok(secondSync.upToDate >= 3, 'Todos os arquivos devem constar como up-to-date');
  assert.ok(parseFloat(secondSync.durationMs) < 100, 'Verificação incremental deve ser sub-100ms');
});

test('3. Busca BM25 sub-15ms recupera conceitos técnicos com ranking de relevância', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  const search1 = searchKnowledge('idempotency', { dbPath: TEST_DB });
  assert.ok(search1.count >= 1, 'Deve encontrar resultados para idempotency');
  assert.match(search1.results[0].title, /API Design/i);
  assert.ok(parseFloat(search1.durationMs) < 30, 'Latência de busca deve ser ultra-baixa');

  const search2 = searchKnowledge('composite index', { dbPath: TEST_DB });
  assert.ok(search2.count >= 1, 'Deve encontrar resultados para composite index');
  assert.match(search2.results[0].title, /Database Indexing/i);
});

test('4. Filtro por domínio isola o contexto e evita contaminação', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  const dbOnly = searchKnowledge('index', { dbPath: TEST_DB, domain: 'Infrastructure' });
  assert.ok(dbOnly.count >= 1);
  for (const r of dbOnly.results) {
    assert.match(r.domain, /Infrastructure/i);
  }
});

test('5. Security: path containment and symlink blocking prevent directory escape', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-rag-sec-'));
  try {
    const vaultDir = path.join(tmpRoot, 'vault');
    const outsideDir = path.join(tmpRoot, 'outside');
    fs.mkdirSync(vaultDir, { recursive: true });
    fs.mkdirSync(outsideDir, { recursive: true });

    const safeFile = path.join(vaultDir, 'safe.md');
    const secretFile = path.join(outsideDir, 'secret.md');
    fs.writeFileSync(safeFile, '# Safe Playbook\nidempotency works\n', 'utf8');
    fs.writeFileSync(secretFile, '# Secret Outside\nULTRA_SECRET_TOKEN_XYZ\n', 'utf8');

    const rootReal = fs.realpathSync(vaultDir);
    assert.equal(isPathInsideRoot(fs.realpathSync(safeFile), rootReal), true);
    assert.equal(isPathInsideRoot(fs.realpathSync(secretFile), rootReal), false);
    assert.equal(isPathInsideRoot(path.resolve(vaultDir, '..', 'vault_evil', 'a.md'), rootReal), false);

    try {
      fs.symlinkSync(secretFile, path.join(vaultDir, 'link_escape.md'));
    } catch (err) {
      // Windows without Developer Mode may forbid creating symlinks (EPERM); containment guard above still verified.
      if (err.code !== 'EPERM' && err.code !== 'EACCES') throw err;
    }

    const dbPath = path.join(tmpRoot, 'sec.db');
    syncKnowledge(vaultDir, dbPath);
    const leaked = searchKnowledge('ULTRA_SECRET_TOKEN_XYZ', { dbPath });
    assert.equal(leaked.count, 0, 'External symlink content must never be indexed');

    const files = getAllMarkdownFiles(vaultDir);
    assert.equal(files.length, 1);
    assert.equal(path.basename(files[0]), 'safe.md');
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('6. Security: FTS5 syntax injection, control chars, LIKE wildcards, and limit clamping', () => {
  syncKnowledge(PLAYBOOKS_DIR, TEST_DB);

  assert.equal(sanitizeFtsQuery('  " OR NOT AND NEAR/5 (((***))) \x00 \x07  '), '');

  const hostileRes = searchKnowledge('"idempotency" OR 1=1 -- NEAR/5 (((*))) \x00', { dbPath: TEST_DB });
  assert.ok(hostileRes.count >= 1, 'Safe sanitization still finds legitimate token');

  const emptyHostile = searchKnowledge('AND OR NOT NEAR ***', { dbPath: TEST_DB });
  assert.equal(emptyHostile.count, 0);

  assert.equal(escapeLikePattern('100%_test\\dom'), '100\\%\\_test\\\\dom');
  const wildcardDomain = searchKnowledge('idempotency', { dbPath: TEST_DB, domain: '%' });
  assert.equal(wildcardDomain.count, 0, 'Literal % must not act as SQL LIKE wildcard');

  const underscoreDomain = searchKnowledge('idempotency', { dbPath: TEST_DB, domain: '_' });
  assert.equal(underscoreDomain.count, 0, 'Literal _ must not act as SQL LIKE wildcard');

  assert.equal(clampLimit(-10), 1);
  assert.equal(clampLimit(0), 1);
  assert.equal(clampLimit(NaN, 3), 3);
  assert.equal(clampLimit(9999), 50);
  assert.equal(clampLimit(7.9), 7);
});

test('7. v2.0: stripFrontmatter and weighted reciprocalRankFusion', () => {
  const md = '---\ntitle: Demo\ndomain: Security\n---\n\n# Heading\nBody --- divider preserved';
  assert.equal(stripFrontmatter(md), '# Heading\nBody --- divider preserved');

  const fts = [
    { filepath: 'a.md', title: 'A' },
    { filepath: 'b.md', title: 'B' },
    { filepath: 'a.md', title: 'A-dup' },
  ];
  const vec = [
    { filepath: 'b.md', title: 'B' },
    { filepath: 'c.md', title: 'C' },
  ];

  const fused = reciprocalRankFusion(fts, vec, { k: 60, limit: 2 });
  assert.equal(fused.length, 2);
  assert.equal(fused[0].filepath, 'b.md', 'Present in both lists ranks first');
  assert.equal(fused[1].filepath, 'a.md');
  assert.ok(fused[0].rrf_score > fused[1].rrf_score);
});

test('8. v2.0: hybrid search and sync degrade gracefully to FTS5 when Python worker is missing', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'flash-rag-hyb-'));
  try {
    const dbPath = path.join(tmpRoot, 'hyb.db');
    const missingBin = path.join(tmpRoot, 'nonexistent_python_binary');

    const syncRes = syncHybrid(PLAYBOOKS_DIR, dbPath, { pythonBin: missingBin });
    assert.equal(syncRes.hybrid, false);
    assert.equal(syncRes.mode, 'fts5-fallback');
    assert.ok(syncRes.indexed >= 3);

    const searchRes = searchHybrid('idempotency', { dbPath, pythonBin: missingBin, limit: 3 });
    assert.equal(searchRes.hybrid, false);
    assert.equal(searchRes.mode, 'fts5-fallback');
    assert.ok(searchRes.count >= 1);
    assert.match(searchRes.results[0].title, /API Design/i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
