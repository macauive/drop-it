import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import pg from "pg";
import { mkdir } from "node:fs/promises";
import type { Config } from "./config.js";

export interface Queryable {
  query<T>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
}
export interface Database extends Queryable {
  transaction<T>(fn: (tx: Queryable) => Promise<T>): Promise<T>;
  nativePostgres?: boolean;
  close(): Promise<void>;
}
export async function openDatabase(
  config: Pick<Config, "dataDir"> & Partial<Pick<Config, "databaseUrl">>,
): Promise<Database> {
  if (config.databaseUrl) {
    const pool = new pg.Pool({
      connectionString: config.databaseUrl,
      max: 5,
      connectionTimeoutMillis: 5000,
      query_timeout: 15000,
      statement_timeout: 15000,
      lock_timeout: 5000,
      idle_in_transaction_session_timeout: 15000,
    });
    // Idle connections emit outside any request promise. Do not log connection
    // strings or provider errors, and let the pool replace failed clients.
    pool.on("error", () =>
      console.error("Database connection interrupted", {
        code: "DATABASE_CONNECTION_ERROR",
      }),
    );
    return {
      nativePostgres: true,
      query: async <T>(sql: string, params?: unknown[]) => ({
        rows: (await pool.query(sql, params)).rows as T[],
      }),
      transaction: async (fn) => {
        const client = await pool.connect();
        let connectionError: Error | undefined;
        // A checked-out client has no pool error listener. In particular an
        // idle transaction can be terminated while its callback awaits I/O.
        const interrupted = (error: Error) => {
          connectionError = error;
          console.error("Database connection interrupted", {
            code: "DATABASE_CONNECTION_ERROR",
          });
        };
        client.on("error", interrupted);
        try {
          await client.query("BEGIN");
          const value = await fn({
            query: async <T>(sql: string, params?: unknown[]) => {
              if (connectionError) throw connectionError;
              return { rows: (await client.query(sql, params)).rows as T[] };
            },
          });
          if (connectionError) throw connectionError;
          await client.query("COMMIT");
          return value;
        } catch (error) {
          if (!connectionError) {
            try {
              await client.query("ROLLBACK");
            } catch (rollbackError) {
              // Discard an unusable client without replacing the original
              // failure with a second error from a failed rollback.
              connectionError =
                rollbackError instanceof Error
                  ? rollbackError
                  : new Error("Database rollback failed");
            }
          }
          throw error;
        } finally {
          // release restores the pool's error listener before ours is removed.
          client.release(connectionError);
          client.removeListener("error", interrupted);
        }
      },
      close: () => pool.end(),
    };
  }
  await mkdir(config.dataDir, { recursive: true, mode: 0o700 });
  const db = new PGlite(`${config.dataDir}/postgres`, {
    extensions: { vector, pg_trgm },
  });
  await db.waitReady;
  return {
    query: (sql, params) => db.query(sql, params),
    transaction: (fn) => db.transaction(fn),
    close: () => db.close(),
  };
}

export async function migrate(db: Database) {
  // Check the version under the same transaction lock as its DDL. No session
  // lock can escape back into the pool on a failed migration.
  const step = (run: (tx: Queryable) => Promise<void>) =>
    db.transaction(async (tx) => {
      if (db.nativePostgres)
        await tx.query("SELECT pg_advisory_xact_lock(731224,1)");
      await run(tx);
    });
  await step(async (tx) => {
    await tx.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY)`,
    );
    const { rows } = await tx.query<{ version: number }>(
      "SELECT version FROM schema_migrations WHERE version = 1",
    );
    if (rows.length) return;
    await tx.query(`CREATE TABLE users (
      id uuid PRIMARY KEY, singleton boolean UNIQUE DEFAULT true CHECK(singleton IS NOT FALSE),
      password_hash text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
    )`);
    await tx.query(
      `CREATE TABLE sessions (hash text PRIMARY KEY, owner uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL)`,
    );
    await tx.query(`CREATE TABLE attachments (
      id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users(id), bytes bytea NOT NULL,
      mime text NOT NULL, digest text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(owner,id)
    )`);
    await tx.query(`CREATE TABLE sources (
      id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users(id), original_text text NOT NULL,
      url text NOT NULL, attachment_id uuid, fingerprint text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE(owner,id), FOREIGN KEY(owner,attachment_id) REFERENCES attachments(owner,id)
    )`);
    await tx.query(`CREATE TABLE items (
      id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users(id), source_id uuid NOT NULL,
      title text NOT NULL, summary text NOT NULL, category text NOT NULL CHECK(category IN ('Learn','Build','Try','Buy','Read','Other')),
      status text NOT NULL DEFAULT 'Saved' CHECK(status IN ('Saved','In progress','Done','Dismissed')),
      tags text[] NOT NULL, notes text NOT NULL, revision integer NOT NULL DEFAULT 1,
      created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
      FOREIGN KEY(owner,source_id) REFERENCES sources(owner,id)
    )`);
    await tx.query(
      `CREATE INDEX items_owner_created ON items(owner,created_at DESC)`,
    );
    await tx.query(
      `CREATE INDEX sources_owner_fingerprint ON sources(owner,fingerprint)`,
    );
    await tx.query(
      `CREATE TABLE save_requests (owner uuid NOT NULL REFERENCES users(id), request_id uuid NOT NULL, fingerprint text NOT NULL, item_id uuid, PRIMARY KEY(owner,request_id))`,
    );
    await tx.query(
      `CREATE TABLE oauth_clients (id text PRIMARY KEY, data jsonb NOT NULL)`,
    );
    await tx.query(
      `CREATE TABLE oauth_pending (id text PRIMARY KEY, client_id text NOT NULL, params jsonb NOT NULL, expires_at timestamptz NOT NULL)`,
    );
    await tx.query(
      `CREATE TABLE oauth_codes (hash text PRIMARY KEY, owner uuid NOT NULL REFERENCES users(id), client_id text NOT NULL, params jsonb NOT NULL, expires_at timestamptz NOT NULL)`,
    );
    await tx.query(
      `CREATE TABLE oauth_tokens (hash text PRIMARY KEY, family uuid NOT NULL, owner uuid NOT NULL REFERENCES users(id), client_id text NOT NULL, kind text NOT NULL, scopes text[] NOT NULL, resource text NOT NULL, expires_at timestamptz NOT NULL)`,
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(1)");
  });
  await step(async (tx) => {
    const { rows } = await tx.query(
      "SELECT version FROM schema_migrations WHERE version=2",
    );
    if (rows.length) return;
    await tx.query("ALTER TABLE items DROP CONSTRAINT items_category_check");
    await tx.query(
      "ALTER TABLE items ADD CONSTRAINT items_category_check CHECK(char_length(category) BETWEEN 1 AND 60 AND category=btrim(category))",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(2)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=3"))
        .rows.length
    )
      return;
    await tx.query(
      "ALTER TABLE items ADD CONSTRAINT items_owner_id_unique UNIQUE(owner,id)",
    );
    await tx.query(`CREATE TABLE item_embeddings (
      owner uuid NOT NULL, item_id uuid NOT NULL, model text NOT NULL,
      fingerprint text NOT NULL, vector double precision[] NOT NULL,
      PRIMARY KEY(owner,item_id), FOREIGN KEY(owner,item_id) REFERENCES items(owner,id) ON DELETE CASCADE
    )`);
    await tx.query("INSERT INTO schema_migrations(version) VALUES(3)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=4"))
        .rows.length
    )
      return;
    await tx.query(
      "ALTER TABLE attachments ADD COLUMN filename text NOT NULL DEFAULT 'source', ADD COLUMN original_text text NOT NULL DEFAULT ''",
    );
    await tx.query(
      "UPDATE attachments SET filename=CASE mime WHEN 'image/png' THEN 'source.png' WHEN 'image/jpeg' THEN 'source.jpg' WHEN 'image/webp' THEN 'source.webp' ELSE 'source' END",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(4)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=5"))
        .rows.length
    )
      return;
    await tx.query("ALTER TABLE items DROP CONSTRAINT items_status_check");
    await tx.query(
      "UPDATE items SET status='Archived',revision=revision+1,updated_at=now() WHERE status='Dismissed'",
    );
    await tx.query(
      "ALTER TABLE items ADD CONSTRAINT items_status_check CHECK(status IN ('Saved','In progress','Done','Archived'))",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(5)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=6"))
        .rows.length
    )
      return;
    await tx.query(
      "ALTER TABLE items ADD COLUMN is_saved boolean NOT NULL DEFAULT false, ADD COLUMN trashed_at timestamptz",
    );
    await tx.query(
      "UPDATE items SET trashed_at=now(),revision=revision+1,updated_at=now() WHERE status='Archived'",
    );
    await tx.query("ALTER TABLE items DROP COLUMN status");
    await tx.query(
      "CREATE INDEX items_trash_expiry ON items(trashed_at) WHERE trashed_at IS NOT NULL",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(6)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=7"))
        .rows.length
    )
      return;
    await tx.query(`ALTER TABLE users
      ADD COLUMN auth_version integer NOT NULL DEFAULT 0 CHECK(auth_version >= 0),
      ADD COLUMN recovery_hash text,
      ADD COLUMN recovery_created_at timestamptz,
      ADD CONSTRAINT users_recovery_state CHECK(
        (recovery_hash IS NULL AND recovery_created_at IS NULL) OR
        (recovery_hash IS NOT NULL AND recovery_hash ~ '^[a-f0-9]{64}$' AND recovery_created_at IS NOT NULL)
      )`);
    await tx.query(`ALTER TABLE sessions
      ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
      ADD COLUMN label text NOT NULL DEFAULT 'Existing browser session',
      ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
      ADD COLUMN last_seen_at timestamptz NOT NULL DEFAULT now(),
      ADD CONSTRAINT sessions_public_id_unique UNIQUE(id),
      ADD CONSTRAINT sessions_label_length CHECK(char_length(label) BETWEEN 1 AND 80)`);
    // Existing sessions have a seven-day lifetime; retain their tokens and
    // derive an approximate creation time without inventing device history.
    await tx.query(`UPDATE sessions SET
      created_at=LEAST(now(),expires_at-interval '7 days'),
      last_seen_at=LEAST(now(),expires_at-interval '7 days')`);
    await tx.query(
      "CREATE INDEX sessions_owner_seen ON sessions(owner,last_seen_at DESC)",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(7)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=8"))
        .rows.length
    )
      return;
    // Retain the original singleton owner and all ownership UUIDs. New accounts
    // use NULL for singleton; PostgreSQL's unique constraint permits multiple NULLs.
    await tx.query(`ALTER TABLE users ADD COLUMN username text UNIQUE,
      ADD CONSTRAINT users_username_format CHECK(username IS NULL OR
        (username ~ '^[a-z0-9][a-z0-9_-]{2,39}$' AND username <> 'owner'))`);
    await tx.query(
      "CREATE UNIQUE INDEX users_recovery_hash_unique ON users(recovery_hash) WHERE recovery_hash IS NOT NULL",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(8)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=9"))
        .rows.length
    )
      return;
    await tx.query(
      "ALTER TABLE users ADD COLUMN ai_search_enabled boolean NOT NULL DEFAULT false",
    );
    await tx.query(
      "ALTER TABLE sources ADD COLUMN normalized_url text NOT NULL DEFAULT ''",
    );
    await tx.query("UPDATE sources SET normalized_url=split_part(url,'#',1)");
    await tx.query(
      "CREATE INDEX sources_owner_normalized_url ON sources(owner,normalized_url) WHERE normalized_url<>''",
    );
    await tx.query(
      "CREATE INDEX sources_owner_attachment ON sources(owner,attachment_id)",
    );
    await tx.query("CREATE INDEX items_owner_source ON items(owner,source_id)");
    await tx.query(`ALTER TABLE items ADD COLUMN reviewed_transcription text,
      ADD COLUMN transcription_updated_at timestamptz,
      ADD CONSTRAINT reviewed_transcription_length CHECK(char_length(reviewed_transcription)<=50000),
      ADD CONSTRAINT reviewed_transcription_state CHECK((reviewed_transcription IS NULL) = (transcription_updated_at IS NULL))`);
    await tx.query(
      "CREATE TABLE capacity_lock (id integer PRIMARY KEY CHECK(id=1))",
    );
    await tx.query("INSERT INTO capacity_lock(id) VALUES(1)");
    await tx.query(`CREATE TABLE portability_imports (
      owner uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, request_id uuid NOT NULL,
      archive_digest text NOT NULL, item_count integer NOT NULL CHECK(item_count>=0),
      source_count integer NOT NULL CHECK(source_count>=0), file_count integer NOT NULL CHECK(file_count>=0),
      created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(owner,request_id))`);
    await tx.query("INSERT INTO schema_migrations(version) VALUES(9)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=10"))
        .rows.length
    )
      return;
    await tx.query(
      "ALTER TABLE users ADD COLUMN chatgpt_plan_selected boolean NOT NULL DEFAULT false",
    );
    await tx.query(`CREATE TABLE chatgpt_connections (
      owner uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      issuer text NOT NULL, client_id text NOT NULL, subject text NOT NULL,
      credentials text, expires_at timestamptz,
      UNIQUE(issuer,client_id,subject)
    )`);
    await tx.query(`CREATE TABLE chatgpt_pending (
      hash text PRIMARY KEY, browser_hash text NOT NULL, data text NOT NULL,
      owner uuid REFERENCES users(id) ON DELETE CASCADE,
      expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
    )`);
    await tx.query("INSERT INTO schema_migrations(version) VALUES(10)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=11"))
        .rows.length
    )
      return;
    // Additive migration: legacy IDs, password hashes, sessions, libraries and
    // OAuth/ChatGPT credentials are deliberately untouched.
    await tx.query(`ALTER TABLE users ADD COLUMN email text UNIQUE,
      ADD COLUMN email_verified_at timestamptz,
      ADD CONSTRAINT users_email_state CHECK((email IS NULL) = (email_verified_at IS NULL)),
      ADD CONSTRAINT users_email_normalized CHECK(email IS NULL OR
        (email=lower(email) AND email=btrim(email) AND char_length(email) BETWEEN 3 AND 254))`);
    await tx.query(`CREATE TABLE email_challenges (
      hash text PRIMARY KEY, email text NOT NULL,
      purpose text NOT NULL CHECK(purpose IN ('signup','link','reset')),
      owner uuid REFERENCES users(id) ON DELETE CASCADE,
      auth_version integer, password_hash text, code_hash text NOT NULL,
      attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
      expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes',
      UNIQUE(email,purpose),
      CHECK((purpose='signup' AND owner IS NULL AND auth_version IS NULL AND password_hash IS NOT NULL)
        OR (purpose IN ('link','reset') AND owner IS NOT NULL AND auth_version IS NOT NULL AND password_hash IS NULL))
    )`);
    await tx.query(`CREATE TABLE email_request_limits (
      key text PRIMARY KEY, starts_at timestamptz NOT NULL DEFAULT now(),
      last_at timestamptz NOT NULL DEFAULT now(), count integer NOT NULL DEFAULT 1
    )`);
    await tx.query("INSERT INTO schema_migrations(version) VALUES(11)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=12"))
        .rows.length
    )
      return;
    await tx.query(`CREATE TABLE email_outbox (
      id uuid PRIMARY KEY,
      owner uuid REFERENCES users(id) ON DELETE CASCADE,
      challenge_hash text UNIQUE REFERENCES email_challenges(hash) ON DELETE CASCADE,
      payload text,
      status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','accepted','failed')),
      attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
      next_attempt_at timestamptz NOT NULL DEFAULT now(),
      locked_until timestamptz, lease_token uuid,
      provider_id text, failure_code text,
      created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL,
      CHECK((status='pending')=(payload IS NOT NULL)),
      CHECK((locked_until IS NULL)=(lease_token IS NULL)),
      CHECK(payload IS NULL OR octet_length(payload)<=8192)
    )`);
    await tx.query(
      `CREATE INDEX email_outbox_due ON email_outbox(next_attempt_at,created_at) WHERE status='pending'`,
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(12)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=13"))
        .rows.length
    )
      return;
    await tx.query("ALTER TABLE sources ADD COLUMN page_snapshot jsonb");
    await tx.query(`CREATE TABLE page_captures (
      id uuid PRIMARY KEY, owner uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      url text NOT NULL, snapshot jsonb, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      CHECK(octet_length(url)<=8192), CHECK(snapshot IS NULL OR octet_length(snapshot::text)<=200000)
    )`);
    await tx.query(
      "CREATE INDEX page_captures_usage ON page_captures(created_at,owner)",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(13)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=14"))
        .rows.length
    )
      return;
    await tx.query(`CREATE TABLE rate_limit_counters (
      key text NOT NULL, window_start timestamptz NOT NULL,
      hits integer NOT NULL CHECK(hits>=0), PRIMARY KEY(key,window_start)
    )`);
    await tx.query(
      "CREATE INDEX rate_limit_counters_window ON rate_limit_counters(window_start)",
    );
    await tx.query(
      "ALTER TABLE oauth_clients ADD COLUMN last_used_at timestamptz NOT NULL DEFAULT clock_timestamp()",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(14)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=15"))
        .rows.length
    )
      return;
    await tx.query("CREATE EXTENSION IF NOT EXISTS vector");
    await tx.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
    await tx.query(
      "ALTER TABLE items ADD COLUMN search_text text NOT NULL DEFAULT ''",
    );
    await tx.query(
      "CREATE INDEX items_search_text ON items USING gin(search_text gin_trgm_ops)",
    );
    // Keep the text backfill within the normal per-statement deadline, even
    // on the smallest database CPU allocation. No request timeout is raised.
    let cursor: string | null = null;
    for (;;) {
      const { rows }: { rows: { id: string }[] } = await tx.query<{
        id: string;
      }>(
        `WITH batch AS MATERIALIZED (SELECT id FROM items WHERE $1::uuid IS NULL OR id>$1::uuid ORDER BY id LIMIT 250)
        UPDATE items i SET search_text=lower(concat_ws(' ',i.title,i.summary,array_to_string(i.tags,' '),i.notes,
          concat_ws(' ',COALESCE(i.reviewed_transcription,s.original_text),s.page_snapshot->>'text'),s.url))
        FROM batch b,sources s WHERE i.id=b.id AND s.owner=i.owner AND s.id=i.source_id RETURNING i.id`,
        [cursor],
      );
      if (!rows.length) break;
      cursor = rows
        .map((row) => row.id)
        .sort()
        .at(-1)!;
    }
    await tx.query(`CREATE FUNCTION drop_it_item_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        NEW.search_text := COALESCE((SELECT lower(concat_ws(' ',NEW.title,NEW.summary,array_to_string(NEW.tags,' '),NEW.notes,
          concat_ws(' ',COALESCE(NEW.reviewed_transcription,s.original_text),s.page_snapshot->>'text'),s.url))
          FROM sources s WHERE s.owner=NEW.owner AND s.id=NEW.source_id),'');
        RETURN NEW;
      END $$`);
    await tx.query(`CREATE TRIGGER item_search_text BEFORE INSERT OR UPDATE OF title,summary,tags,notes,reviewed_transcription,source_id
      ON items FOR EACH ROW EXECUTE FUNCTION drop_it_item_search_text()`);
    await tx.query(`CREATE FUNCTION drop_it_source_search_text() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        UPDATE items i SET search_text=lower(concat_ws(' ',i.title,i.summary,array_to_string(i.tags,' '),i.notes,
          concat_ws(' ',COALESCE(i.reviewed_transcription,NEW.original_text),NEW.page_snapshot->>'text'),NEW.url))
          WHERE i.owner=NEW.owner AND i.source_id=NEW.id;
        DELETE FROM item_embeddings e USING items i WHERE e.owner=NEW.owner AND e.item_id=i.id AND i.owner=e.owner AND i.source_id=NEW.id;
        RETURN NEW;
      END $$`);
    await tx.query(`CREATE TRIGGER source_search_text AFTER UPDATE OF original_text,url,page_snapshot
      ON sources FOR EACH ROW EXECUTE FUNCTION drop_it_source_search_text()`);
    // Retain the old cache for rollback and bounded, no-provider cache reuse.
    await tx.query(
      "ALTER TABLE item_embeddings ADD COLUMN embedding vector(512), ADD COLUMN indexed_revision integer",
    );
    await tx.query(
      "ALTER TABLE users ADD COLUMN ai_search_epoch integer NOT NULL DEFAULT 0",
    );
    // The previous consent described at most 1,000 drops per search. Ask for a
    // new opt-in before enabling larger, background indexing for existing users.
    await tx.query(
      "UPDATE users SET ai_search_enabled=false,ai_search_epoch=1 WHERE ai_search_enabled=true",
    );
    await tx.query(`CREATE TABLE search_index_jobs (
      owner uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      scope jsonb NOT NULL, epoch integer NOT NULL,
      requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      retry_at timestamptz NOT NULL DEFAULT clock_timestamp(),
      lease_token uuid, locked_until timestamptz,
      CHECK (octet_length(scope::text)<=2048),
      CHECK ((lease_token IS NULL)=(locked_until IS NULL))
    )`);
    await tx.query(
      "CREATE INDEX search_index_jobs_due ON search_index_jobs(retry_at,requested_at)",
    );
    await tx.query("INSERT INTO schema_migrations(version) VALUES(15)");
  });
  await step(async (tx) => {
    if (
      (await tx.query("SELECT version FROM schema_migrations WHERE version=16"))
        .rows.length
    )
      return;
    await tx.query(`ALTER TABLE users
      ADD COLUMN onboarding_dismissed boolean NOT NULL DEFAULT false,
      ADD COLUMN onboarding_found boolean NOT NULL DEFAULT false,
      ADD COLUMN onboarding_website_only boolean NOT NULL DEFAULT false`);
    // Existing accounts can opt into the guide from Settings. Newly created
    // accounts get it automatically, including accounts created via OAuth.
    await tx.query("UPDATE users SET onboarding_dismissed=true");
    await tx.query("INSERT INTO schema_migrations(version) VALUES(16)");
  });
}
