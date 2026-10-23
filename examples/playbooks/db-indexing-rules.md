# 🗄️ PostgreSQL Database Indexing & Query Optimization

> **Domain:** Data Infrastructure & High-Performance SQL  
> **Source:** Database Engineering Playbook

---

## ⚡ Indexing Heuristics

1. **Composite Index Column Ordering:**
   - Order columns from highest cardinality to lowest cardinality: `(tenant_id, status, created_at DESC)`.
   - Equality columns come FIRST; range/comparison operators (`>`, `<`, `BETWEEN`) come LAST.

2. **Partial Indexes for Soft Deletes:**
   - Always index active rows only when `deleted_at IS NULL`:
   ```sql
   CREATE INDEX idx_active_users ON users (email) WHERE deleted_at IS NULL;
   ```

3. **N+1 Prevention:**
   - Prohibit ORM queries inside `.map()` loops.
   - Use `LATERAL JOIN`, batch CTEs, or explicit `DataLoader` batched keys.
