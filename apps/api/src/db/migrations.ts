import type { Sql } from './sql';

/**
 * Forward-only migrations, applied in order inside a transaction and
 * recorded in schema_migrations. Never edit a migration that has shipped;
 * add a new one.
 */
export const MIGRATIONS: { id: number; name: string; sql: string }[] = [
  {
    id: 1, name: 'initial',
    sql: `
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text UNIQUE NOT NULL,
  display_name text NOT NULL,
  google_sub text UNIQUE,
  password_hash text,
  tier text NOT NULL DEFAULT 'free',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  units text NOT NULL DEFAULT 'mm',
  head_revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TYPE project_role AS ENUM ('owner', 'editor', 'viewer');
CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role project_role NOT NULL,
  PRIMARY KEY (project_id, user_id)
);
CREATE INDEX project_members_user ON project_members(user_id);
CREATE TABLE revisions (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq integer NOT NULL,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  ops jsonb NOT NULL DEFAULT '[]',
  snapshot_key text,
  snapshot_bytes integer,
  entity_count integer,
  label text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, seq)
);
CREATE TABLE refresh_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id uuid NOT NULL,
  token_hash text UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  replaced_by uuid,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX refresh_tokens_family ON refresh_tokens(family_id);
CREATE TABLE jobs (
  id text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
  kind text NOT NULL,
  format text NOT NULL,
  finalized boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  actor_id uuid,
  action text NOT NULL,
  target text,
  meta jsonb,
  ip inet,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_actor ON audit_log(actor_id, created_at);
`,
  },
  {
    id: 2, name: 'live collaboration',
    sql: `
ALTER TABLE projects ADD COLUMN live_seq bigint NOT NULL DEFAULT 0;
ALTER TABLE projects ADD COLUMN live_handle_hwm bigint NOT NULL DEFAULT 0;
ALTER TABLE revisions ADD COLUMN live_seq bigint NOT NULL DEFAULT 0;
CREATE TABLE live_ops (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  seq bigint NOT NULL,
  author_id uuid REFERENCES users(id) ON DELETE SET NULL,
  client_id text NOT NULL,
  client_seq integer NOT NULL,
  ops jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, seq)
);
`,
  },
];

export const migrate = async (sql: Sql): Promise<number[]> => {
  await sql.query(`CREATE TABLE IF NOT EXISTS schema_migrations (id integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied: number[] = [];
  for (const m of MIGRATIONS) {
    const done = await sql.tx(async (q) => {
      // Serialize concurrent API boots on real Postgres.
      if (sql.kind === 'postgres') await q.query('SELECT pg_advisory_xact_lock(727274)');
      const { rows } = await q.query('SELECT 1 FROM schema_migrations WHERE id = $1', [m.id]);
      if (rows.length) return false;
      await q.exec(m.sql);
      await q.query('INSERT INTO schema_migrations (id, name) VALUES ($1, $2)', [m.id, m.name]);
      return true;
    });
    if (done) applied.push(m.id);
  }
  return applied;
};
