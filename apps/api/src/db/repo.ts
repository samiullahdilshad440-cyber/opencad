import type { Queryable, Sql } from './sql';

export type Role = 'owner' | 'editor' | 'viewer';
export const ROLE_RANK: Record<Role, number> = { viewer: 1, editor: 2, owner: 3 };

export interface UserRow { id: string; email: string; display_name: string; tier: 'free' | 'pro'; password_hash: string | null; google_sub: string | null }
export interface ProjectRow { id: string; owner_id: string; name: string; units: string; head_revision: number; created_at: Date; updated_at: Date }
export interface RevisionRow { seq: number; live_seq: number; author_id: string | null; author_name: string | null; snapshot_key: string | null; snapshot_bytes: number | null; entity_count: number | null; label: string | null; created_at: Date }

const PROJECT_COLS = 'p.id, p.owner_id, p.name, p.units, p.head_revision::int AS head_revision, p.created_at, p.updated_at';

/** All SQL lives here; routes never build queries. Parameterized throughout. */
export class Repo {
  constructor(readonly sql: Sql) {}

  // ── users ──
  async userByEmail(email: string) { return (await this.sql.query<UserRow>('SELECT * FROM users WHERE email = $1', [email])).rows[0]; }
  async userById(id: string) { return (await this.sql.query<UserRow>('SELECT * FROM users WHERE id = $1', [id])).rows[0]; }
  async createUser(email: string, displayName: string, passwordHash: string | null, googleSub: string | null = null) {
    return (await this.sql.query<UserRow>(
      'INSERT INTO users (email, display_name, password_hash, google_sub) VALUES ($1, $2, $3, $4) RETURNING *',
      [email, displayName, passwordHash, googleSub],
    )).rows[0]!;
  }
  /** Google sign-in: match by subject, else link to a verified e-mail, else create. */
  async upsertGoogleUser(sub: string, email: string, name: string) {
    return this.sql.tx(async (q) => {
      const bySub = (await q.query<UserRow>('SELECT * FROM users WHERE google_sub = $1', [sub])).rows[0];
      if (bySub) return bySub;
      const byEmail = (await q.query<UserRow>('UPDATE users SET google_sub = $2 WHERE email = $1 AND google_sub IS NULL RETURNING *', [email, sub])).rows[0];
      if (byEmail) return byEmail;
      return (await q.query<UserRow>('INSERT INTO users (email, display_name, google_sub) VALUES ($1, $2, $3) RETURNING *', [email, name, sub])).rows[0]!;
    });
  }

  // ── refresh tokens ──
  async insertRefresh(q: Queryable, userId: string, familyId: string, hash: string, expiresAt: Date, ua: string | null) {
    return (await q.query<{ id: string }>(
      'INSERT INTO refresh_tokens (user_id, family_id, token_hash, expires_at, user_agent) VALUES ($1, $2, $3, $4, $5) RETURNING id',
      [userId, familyId, hash, expiresAt, ua],
    )).rows[0]!.id;
  }
  async refreshByHash(q: Queryable, hash: string) {
    return (await q.query<{ id: string; user_id: string; family_id: string; expires_at: Date; revoked_at: Date | null }>(
      'SELECT id, user_id, family_id, expires_at, revoked_at FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE', [hash],
    )).rows[0];
  }
  async revokeRefresh(q: Queryable, id: string, replacedBy: string | null) {
    await q.query('UPDATE refresh_tokens SET revoked_at = now(), replaced_by = $2 WHERE id = $1 AND revoked_at IS NULL', [id, replacedBy]);
  }
  async revokeFamily(q: Queryable, familyId: string) {
    await q.query('UPDATE refresh_tokens SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [familyId]);
  }

  // ── projects & membership ──
  async listProjects(userId: string) {
    return (await this.sql.query<ProjectRow & { role: Role }>(
      `SELECT ${PROJECT_COLS}, m.role FROM projects p JOIN project_members m ON m.project_id = p.id WHERE m.user_id = $1 ORDER BY p.updated_at DESC LIMIT 500`, [userId],
    )).rows;
  }
  async project(id: string) { return (await this.sql.query<ProjectRow>(`SELECT ${PROJECT_COLS} FROM projects p WHERE p.id = $1`, [id])).rows[0]; }
  async role(projectId: string, userId: string) {
    return (await this.sql.query<{ role: Role }>('SELECT role FROM project_members WHERE project_id = $1 AND user_id = $2', [projectId, userId])).rows[0]?.role;
  }
  async createProject(ownerId: string, name: string, units: string) {
    return this.sql.tx(async (q) => {
      const p = (await q.query<ProjectRow>(`INSERT INTO projects AS p (owner_id, name, units) VALUES ($1, $2, $3) RETURNING ${PROJECT_COLS}`, [ownerId, name, units])).rows[0]!;
      await q.query(`INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')`, [p.id, ownerId]);
      return p;
    });
  }
  async updateProject(id: string, patch: { name?: string; units?: string }) {
    return (await this.sql.query<ProjectRow>(
      `UPDATE projects AS p SET name = COALESCE($2, name), units = COALESCE($3, units), updated_at = now() WHERE id = $1 RETURNING ${PROJECT_COLS}`,
      [id, patch.name ?? null, patch.units ?? null],
    )).rows[0];
  }
  async deleteProject(id: string) {
    return (await this.sql.query<{ snapshot_key: string }>(
      `WITH keys AS (SELECT snapshot_key FROM revisions WHERE project_id = $1 AND snapshot_key IS NOT NULL), d AS (DELETE FROM projects WHERE id = $1) SELECT snapshot_key FROM keys`, [id],
    )).rows.map((r) => r.snapshot_key);
  }
  async members(projectId: string) {
    return (await this.sql.query<{ user_id: string; email: string; display_name: string; role: Role }>(
      `SELECT m.user_id, u.email, u.display_name, m.role FROM project_members m JOIN users u ON u.id = m.user_id WHERE m.project_id = $1 ORDER BY m.role, u.email`, [projectId],
    )).rows;
  }
  async setMember(projectId: string, userId: string, role: Exclude<Role, 'owner'>) {
    await this.sql.query(
      `INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (project_id, user_id) DO UPDATE SET role = EXCLUDED.role WHERE project_members.role <> 'owner'`,
      [projectId, userId, role],
    );
  }
  async removeMember(projectId: string, userId: string) {
    return (await this.sql.query<{ user_id: string }>(`DELETE FROM project_members WHERE project_id = $1 AND user_id = $2 AND role <> 'owner' RETURNING user_id`, [projectId, userId])).rows.length > 0;
  }

  // ── revisions ──
  /**
   * Optimistic concurrency: the head only advances if it still equals
   * `expectedHead`. Returns the new seq, or null when someone else saved first.
   */
  async commitRevision(projectId: string, expectedHead: number, authorId: string | null, key: string, bytes: number, entityCount: number, label: string | null, liveSeq?: number) {
    return this.sql.tx(async (q) => {
      // A REST save is only allowed when every live op is already in the head revision,
      // so the new revision covers the project's live_seq. A live checkpoint names its own.
      const r = (await q.query<{ head_revision: number; live_seq: number }>(
        `UPDATE projects SET head_revision = head_revision + 1, updated_at = now() WHERE id = $1 AND head_revision = $2
         RETURNING head_revision::int AS head_revision, live_seq::int AS live_seq`,
        [projectId, expectedHead],
      )).rows[0];
      if (!r) return null;
      await q.query(
        'INSERT INTO revisions (project_id, seq, author_id, snapshot_key, snapshot_bytes, entity_count, label, live_seq) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [projectId, r.head_revision, authorId, key, bytes, entityCount, label, liveSeq ?? r.live_seq],
      );
      return r.head_revision;
    });
  }

  // ── live collaboration ──
  /** Where live sync stands: op counter, handle high-water mark, and the op the head revision includes. */
  async liveState(projectId: string) {
    return (await this.sql.query<{ live_seq: number; live_handle_hwm: number; head_revision: number; head_live_seq: number; oldest_op: number | null }>(
      `SELECT p.live_seq::int AS live_seq, p.live_handle_hwm::float8 AS live_handle_hwm, p.head_revision::int AS head_revision,
              COALESCE((SELECT r.live_seq::int FROM revisions r WHERE r.project_id = p.id AND r.seq = p.head_revision), 0) AS head_live_seq,
              (SELECT MIN(o.seq)::int FROM live_ops o WHERE o.project_id = p.id) AS oldest_op
       FROM projects p WHERE p.id = $1`, [projectId],
    )).rows[0];
  }
  /**
   * Append accepted batches (consecutive seqs) in one transaction: group commit.
   * The live_seq guard makes a second writer (another API instance) fail loudly instead of forking history.
   */
  async appendLiveOps(projectId: string, rows: { seq: number; authorId: string; clientId: string; clientSeq: number; ops: unknown[] }[]) {
    if (!rows.length) return;
    const first = rows[0]!.seq, last = rows.at(-1)!.seq;
    return this.sql.tx(async (q) => {
      const ok = (await q.query('UPDATE projects SET live_seq = $2, updated_at = now() WHERE id = $1 AND live_seq = $3 RETURNING id', [projectId, last, first - 1])).rows.length > 0;
      if (!ok) throw new Error(`live_seq for ${projectId} moved underneath this room`);
      const params: unknown[] = [projectId];
      const values = rows.map((r) => {
        params.push(r.seq, r.authorId, r.clientId, r.clientSeq, JSON.stringify(r.ops));
        const b = params.length - 5;
        return `($1, $${b + 1}, $${b + 2}, $${b + 3}, $${b + 4}, $${b + 5})`;
      });
      await q.query(`INSERT INTO live_ops (project_id, seq, author_id, client_id, client_seq, ops) VALUES ${values.join(', ')}`, params);
    });
  }
  async liveOpsSince(projectId: string, afterSeq: number, limit = 100_000) {
    return (await this.sql.query<{ seq: number; author_id: string | null; client_id: string; client_seq: number; ops: unknown }>(
      'SELECT seq::int AS seq, author_id, client_id, client_seq, ops FROM live_ops WHERE project_id = $1 AND seq > $2 ORDER BY seq LIMIT $3', [projectId, afterSeq, limit],
    )).rows.map((r) => ({ ...r, ops: (typeof r.ops === 'string' ? JSON.parse(r.ops) : r.ops) as unknown[] }));
  }
  async liveOpCount(projectId: string, afterSeq: number) {
    return (await this.sql.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM live_ops WHERE project_id = $1 AND seq > $2', [projectId, afterSeq])).rows[0]!.n;
  }
  /** Last batch each client got applied, for de-duplicating resends after a reconnect. */
  async liveClientSeqs(projectId: string) {
    return (await this.sql.query<{ client_id: string; client_seq: number }>(
      'SELECT client_id, MAX(client_seq)::int AS client_seq FROM live_ops WHERE project_id = $1 GROUP BY client_id', [projectId],
    )).rows;
  }
  async pruneLiveOps(projectId: string, throughSeq: number) {
    await this.sql.query('DELETE FROM live_ops WHERE project_id = $1 AND seq <= $2', [projectId, throughSeq]);
  }
  /** Lease a block of object handles at or above `atLeast`; blocks never overlap, even across restarts. */
  async leaseHandles(projectId: string, atLeast: number, size: number) {
    const r = (await this.sql.query<{ end_: number }>(
      `UPDATE projects SET live_handle_hwm = (CEIL(GREATEST(live_handle_hwm, $2) / $3::float8) * $3) + $3 WHERE id = $1 RETURNING live_handle_hwm::float8 AS end_`,
      [projectId, atLeast, size],
    )).rows[0];
    if (!r) throw new Error('project not found');
    return { start: r.end_ - size, end: r.end_ };
  }
  /** Projects whose live ops never made it into a revision (the server stopped mid-session). */
  async projectsWithUnsavedLiveOps() {
    return (await this.sql.query<{ id: string }>(
      `SELECT p.id FROM projects p WHERE p.live_seq > COALESCE((SELECT r.live_seq FROM revisions r WHERE r.project_id = p.id AND r.seq = p.head_revision), 0)`,
    )).rows.map((r) => r.id);
  }
  async revision(projectId: string, seq: number) {
    return (await this.sql.query<RevisionRow>(
      `SELECT r.seq::int AS seq, r.live_seq::int AS live_seq, r.author_id, u.display_name AS author_name, r.snapshot_key, r.snapshot_bytes, r.entity_count, r.label, r.created_at
       FROM revisions r LEFT JOIN users u ON u.id = r.author_id WHERE r.project_id = $1 AND r.seq = $2`, [projectId, seq],
    )).rows[0];
  }
  async revisions(projectId: string, limit: number, before?: number) {
    return (await this.sql.query<RevisionRow>(
      `SELECT r.seq::int AS seq, r.live_seq::int AS live_seq, r.author_id, u.display_name AS author_name, r.snapshot_key, r.snapshot_bytes, r.entity_count, r.label, r.created_at
       FROM revisions r LEFT JOIN users u ON u.id = r.author_id
       WHERE r.project_id = $1 AND ($3::int IS NULL OR r.seq < $3) ORDER BY r.seq DESC LIMIT $2`, [projectId, limit, before ?? null],
    )).rows;
  }

  // ── jobs ──
  async recordJob(id: string, userId: string, projectId: string | null, kind: string, format: string) {
    await this.sql.query('INSERT INTO jobs (id, user_id, project_id, kind, format) VALUES ($1, $2, $3, $4, $5)', [id, userId, projectId, kind, format]);
  }
  async job(id: string) {
    return (await this.sql.query<{ id: string; user_id: string; project_id: string | null; kind: string; format: string; finalized: boolean }>('SELECT * FROM jobs WHERE id = $1', [id])).rows[0];
  }
  /** Returns true for exactly one caller (idempotent finalization). */
  async claimFinalize(id: string) {
    return (await this.sql.query('UPDATE jobs SET finalized = true WHERE id = $1 AND finalized = false RETURNING id', [id])).rows.length > 0;
  }

  // ── audit ──
  async audit(actorId: string | null, action: string, target: string | null, meta: Record<string, unknown> | null, ip: string | null) {
    await this.sql.query('INSERT INTO audit_log (actor_id, action, target, meta, ip) VALUES ($1, $2, $3, $4, $5)', [actorId, action, target, meta && JSON.stringify(meta), ip]);
  }
  async auditFor(actorId: string, limit = 50) {
    return (await this.sql.query<{ action: string; target: string | null; meta: unknown; created_at: Date }>(
      'SELECT action, target, meta, created_at FROM audit_log WHERE actor_id = $1 ORDER BY id DESC LIMIT $2', [actorId, limit],
    )).rows;
  }
}
