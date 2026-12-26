/**
 * Minimal SQL surface shared by node-postgres and PGlite, so one set of
 * repository queries runs against production Postgres and the embedded
 * development/test database alike.
 */
export interface Queryable {
  query<T = Record<string, unknown>>(text: string, params?: unknown[]): Promise<{ rows: T[] }>;
  /** Run a multi-statement script without parameters. */
  exec(text: string): Promise<void>;
}
export interface Sql extends Queryable {
  readonly kind: 'postgres' | 'pglite';
  tx<T>(fn: (q: Queryable) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export const createPostgres = async (url: string, caCert?: string, max = 10): Promise<Sql> => {
  const { default: pg } = await import('pg');
  // With a CA certificate the server's certificate is checked against it (the URL's sslmode would override this, so it is dropped).
  const conn = caCert ? url.replace(/([?&])sslmode=[^&]*&?/, '$1').replace(/[?&]$/, '') : url;
  const pool = new pg.Pool({ connectionString: conn, max, ...(caCert && { ssl: { ca: caCert.replace(/\\n/g, '\n'), rejectUnauthorized: true } }) });
  return {
    kind: 'postgres',
    query: async <T>(text: string, params?: unknown[]) => ({ rows: (await pool.query(text, params)).rows as T[] }),
    exec: async (text) => { await pool.query(text); },
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const r = await fn({
          query: async <T>(t: string, p?: unknown[]) => ({ rows: (await client.query(t, p)).rows as T[] }),
          exec: async (t) => { await client.query(t); },
        });
        await client.query('COMMIT');
        return r;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally { client.release(); }
    },
    close: () => pool.end(),
  };
};

/** Embedded Postgres (WASM). `dataDir` undefined = in-memory. */
export const createPglite = async (dataDir?: string): Promise<Sql> => {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = dataDir ? new PGlite(dataDir) : new PGlite();
  await db.waitReady;
  return {
    kind: 'pglite',
    query: async <T>(text: string, params?: unknown[]) => ({ rows: (await db.query<T>(text, params)).rows }),
    exec: async (text) => { await db.exec(text); },
    tx: (fn) => db.transaction((tx) => fn({
      query: async <T>(t: string, p?: unknown[]) => ({ rows: (await tx.query<T>(t, p)).rows }),
      exec: async (t) => { await tx.exec(t); },
    })),
    close: () => db.close(),
  };
};

/** Postgres error code helper (unique_violation = 23505, invalid_text_representation = 22P02). */
export const pgCode = (e: unknown): string | undefined => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : undefined);
