/**
 * Database client for auth data (single-tenant per deployment).
 *
 * - Production / Preview: set TURSO_DATABASE_URL (+ TURSO_AUTH_TOKEN) for hosted libSQL.
 * - Local: falls back to a SQLite file (default `data/auth.sqlite`).
 * - On first migrate, seeds one company from COMPANY_NAME / SEAT_LIMIT.
 * - Clone this app for another customer rather than adding a second company.
 */
import fs from "node:fs";
import path from "node:path";
import { createClient, type Client } from "@libsql/client";
import { getAuthConfig } from "./auth/config";

type GlobalDb = {
  __authDb?: Client;
  __authDbMigrated?: boolean;
};

const globalForDb = globalThis as typeof globalThis & GlobalDb;

const SCHEMA = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  seat_limit INTEGER NOT NULL CHECK (seat_limit >= 0),
  status TEXT NOT NULL CHECK (status IN ('active', 'disabled')) DEFAULT 'active',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  name TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'active', 'revoked')) DEFAULT 'pending',
  webauthn_user_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_users_company ON users(company_id);

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  company_id TEXT NOT NULL REFERENCES companies(id),
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL,
  transports TEXT,
  device_type TEXT,
  backed_up INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_credentials_user ON webauthn_credentials(user_id);
CREATE INDEX IF NOT EXISTS idx_credentials_active ON webauthn_credentials(user_id, revoked_at);

CREATE TABLE IF NOT EXISTS registration_invitations (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_invitations_user ON registration_invitations(user_id);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('registration', 'authentication')),
  invitation_id TEXT,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
  user_id TEXT REFERENCES users(id),
  company_id TEXT REFERENCES companies(id),
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);
`;

function resolveLocalFileUrl(sqlitePath: string): string {
  if (sqlitePath === ":memory:" || sqlitePath.startsWith("file:")) {
    return sqlitePath === ":memory:" ? "file::memory:" : sqlitePath;
  }
  const absolute = path.resolve(sqlitePath);
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  return `file:${absolute}`;
}

function createDbClient(): Client {
  const config = getAuthConfig();
  if (config.tursoUrl) {
    return createClient({
      url: config.tursoUrl,
      authToken: config.tursoAuthToken || undefined,
    });
  }
  return createClient({
    url: resolveLocalFileUrl(config.sqlitePath),
  });
}

async function migrate(db: Client) {
  await db.executeMultiple(SCHEMA);
  await ensureTenantCompanyRow(db);
}

/**
 * Each deployment serves exactly one company. Seed it from env when the DB is empty.
 * Legacy DBs with multiple companies keep the oldest row as the active tenant.
 */
async function ensureTenantCompanyRow(db: Client) {
  const result = await db.execute(`SELECT COUNT(*) AS count FROM companies`);
  const count = Number(result.rows[0]?.count ?? 0);
  if (count > 0) return;

  const config = getAuthConfig();
  const timestamp = new Date().toISOString();
  await db.execute({
    sql: `INSERT INTO companies (id, name, seat_limit, status, created_at, updated_at)
          VALUES (?, ?, ?, 'active', ?, ?)`,
    args: [crypto.randomUUID(), config.companyName, config.seatLimit, timestamp, timestamp],
  });
}

/** Shared singleton client (safe across hot reloads via globalThis). */
export async function getDb(): Promise<Client> {
  if (!globalForDb.__authDb) {
    globalForDb.__authDb = createDbClient();
    globalForDb.__authDbMigrated = false;
  }
  if (!globalForDb.__authDbMigrated) {
    await migrate(globalForDb.__authDb);
    globalForDb.__authDbMigrated = true;
  }
  return globalForDb.__authDb;
}

export async function setDbForTests(db: Client) {
  await migrate(db);
  globalForDb.__authDb = db;
  globalForDb.__authDbMigrated = true;
}

export async function resetDbForTests() {
  if (globalForDb.__authDb) {
    globalForDb.__authDb.close();
    globalForDb.__authDb = undefined;
    globalForDb.__authDbMigrated = false;
  }
}

export function openMemoryDb(): Client {
  return createClient({ url: "file::memory:" });
}
