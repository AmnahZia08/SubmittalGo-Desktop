/**
 * Low-level SQL access for auth tables (companies, users, credentials, invites, sessions).
 * Prefer calling `services.ts` from API routes; use this module inside the auth domain only.
 */
import type { InArgs, InValue, Row } from "@libsql/client";
import { getDb } from "../db";
import { nowIso } from "./crypto";
import type {
  Company,
  CompanyStatus,
  Invitation,
  SessionRecord,
  SessionRole,
  User,
  UserStatus,
  WebAuthnCredentialRecord,
} from "./types";

type CompanyRow = {
  id: string;
  name: string;
  seat_limit: number | bigint;
  status: CompanyStatus;
  created_at: string;
  updated_at: string;
};

type UserRow = {
  id: string;
  company_id: string;
  name: string;
  status: UserStatus;
  webauthn_user_id: string;
  created_at: string;
  updated_at: string;
};

type CredentialRow = {
  id: string;
  user_id: string;
  company_id: string;
  public_key: ArrayBuffer | Uint8Array | Buffer;
  counter: number | bigint;
  transports: string | null;
  device_type: string | null;
  backed_up: number | bigint;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
};

type InvitationRow = {
  id: string;
  company_id: string;
  user_id: string;
  token_hash: string;
  expires_at: string;
  used_at: string | null;
  created_at: string;
};

type SessionRow = {
  id: string;
  token_hash: string;
  role: SessionRole;
  user_id: string | null;
  company_id: string | null;
  expires_at: string;
  created_at: string;
};

type ChallengeRow = {
  id: string;
  challenge: string;
  type: "registration" | "authentication";
  invitation_id: string | null;
  expires_at: string;
  created_at: string;
};

function asNumber(value: number | bigint): number {
  return typeof value === "bigint" ? Number(value) : value;
}

function asUint8Array(value: ArrayBuffer | Uint8Array | Buffer): Uint8Array {
  if (value instanceof Uint8Array) return value;
  return new Uint8Array(value);
}

function mapCompany(row: CompanyRow): Company {
  return {
    id: row.id,
    name: row.name,
    seatLimit: asNumber(row.seat_limit),
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapUser(row: UserRow): User {
  return {
    id: row.id,
    companyId: row.company_id,
    name: row.name,
    status: row.status,
    webauthnUserId: row.webauthn_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function parseTransports(value: string | null): string[] | undefined {
  if (!value) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed)) return undefined;
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return undefined;
  }
}

function mapCredential(row: CredentialRow): WebAuthnCredentialRecord {
  return {
    id: row.id,
    userId: row.user_id,
    companyId: row.company_id,
    publicKey: asUint8Array(row.public_key),
    counter: asNumber(row.counter),
    transports: parseTransports(row.transports),
    deviceType: row.device_type,
    backedUp: asNumber(row.backed_up) === 1,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

function mapInvitation(row: InvitationRow): Invitation {
  return {
    id: row.id,
    companyId: row.company_id,
    userId: row.user_id,
    tokenHash: row.token_hash,
    expiresAt: row.expires_at,
    usedAt: row.used_at,
    createdAt: row.created_at,
  };
}

function mapSession(row: SessionRow): SessionRecord {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    role: row.role,
    userId: row.user_id,
    companyId: row.company_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

function rowAs<T>(row: Row): T {
  return row as unknown as T;
}

async function getOne<T>(sql: string, args: InArgs = []): Promise<T | null> {
  const db = await getDb();
  const result = await db.execute({ sql, args });
  const row = result.rows[0];
  return row ? rowAs<T>(row) : null;
}

async function getMany<T>(sql: string, args: InArgs = []): Promise<T[]> {
  const db = await getDb();
  const result = await db.execute({ sql, args });
  return result.rows.map((row) => rowAs<T>(row));
}

async function run(sql: string, args: InArgs = []): Promise<void> {
  const db = await getDb();
  await db.execute({ sql, args });
}

export async function insertCompany(company: Company) {
  await run(
    `INSERT INTO companies (id, name, seat_limit, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      company.id,
      company.name,
      company.seatLimit,
      company.status,
      company.createdAt,
      company.updatedAt,
    ],
  );
}

export async function updateCompanyRow(company: {
  id: string;
  name: string;
  seatLimit: number;
  status: CompanyStatus;
  updatedAt: string;
}) {
  await run(
    `UPDATE companies
     SET name = ?, seat_limit = ?, status = ?, updated_at = ?
     WHERE id = ?`,
    [company.name, company.seatLimit, company.status, company.updatedAt, company.id],
  );
}

export async function getCompanyById(id: string): Promise<Company | null> {
  const row = await getOne<CompanyRow>(
    `SELECT id, name, seat_limit, status, created_at, updated_at
     FROM companies WHERE id = ?`,
    [id],
  );
  return row ? mapCompany(row) : null;
}

/** Single-tenant deploy: the oldest company row is the tenant for this app instance. */
export async function getTenantCompany(): Promise<Company | null> {
  const row = await getOne<CompanyRow>(
    `SELECT id, name, seat_limit, status, created_at, updated_at
     FROM companies
     ORDER BY created_at ASC
     LIMIT 1`,
  );
  return row ? mapCompany(row) : null;
}

export async function countCompanies(): Promise<number> {
  const row = await getOne<{ count: number | bigint }>(`SELECT COUNT(*) AS count FROM companies`);
  return asNumber(row?.count ?? 0);
}

export async function countUsersForCompany(companyId: string): Promise<number> {
  const row = await getOne<{ count: number | bigint }>(
    `SELECT COUNT(*) AS count FROM users WHERE company_id = ?`,
    [companyId],
  );
  return asNumber(row?.count ?? 0);
}

export async function countRegisteredUsersForCompany(companyId: string): Promise<number> {
  const row = await getOne<{ count: number | bigint }>(
    `SELECT COUNT(*) AS count FROM users WHERE company_id = ? AND status = 'active'`,
    [companyId],
  );
  return asNumber(row?.count ?? 0);
}

export async function insertUser(user: User) {
  await run(
    `INSERT INTO users (id, company_id, name, status, webauthn_user_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      user.id,
      user.companyId,
      user.name,
      user.status,
      user.webauthnUserId,
      user.createdAt,
      user.updatedAt,
    ],
  );
}

export async function getUserById(id: string): Promise<User | null> {
  const row = await getOne<UserRow>(
    `SELECT id, company_id, name, status, webauthn_user_id, created_at, updated_at
     FROM users WHERE id = ?`,
    [id],
  );
  return row ? mapUser(row) : null;
}

export async function listUsersForCompany(companyId: string): Promise<User[]> {
  const rows = await getMany<UserRow>(
    `SELECT id, company_id, name, status, webauthn_user_id, created_at, updated_at
     FROM users WHERE company_id = ? ORDER BY created_at ASC`,
    [companyId],
  );
  return rows.map(mapUser);
}

export async function updateUserRow(user: {
  id: string;
  name: string;
  status: UserStatus;
  updatedAt: string;
}) {
  await run(`UPDATE users SET name = ?, status = ?, updated_at = ? WHERE id = ?`, [
    user.name,
    user.status,
    user.updatedAt,
    user.id,
  ]);
}

export async function insertCredential(record: {
  id: string;
  userId: string;
  companyId: string;
  publicKey: Uint8Array;
  counter: number;
  transports?: string[];
  deviceType?: string;
  backedUp: boolean;
  createdAt: string;
}) {
  await run(
    `INSERT INTO webauthn_credentials (
       id, user_id, company_id, public_key, counter, transports, device_type,
       backed_up, created_at, last_used_at, revoked_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)`,
    [
      record.id,
      record.userId,
      record.companyId,
      record.publicKey as InValue,
      record.counter,
      record.transports ? JSON.stringify(record.transports) : null,
      record.deviceType ?? null,
      record.backedUp ? 1 : 0,
      record.createdAt,
    ],
  );
}

export async function getCredentialById(id: string): Promise<WebAuthnCredentialRecord | null> {
  const row = await getOne<CredentialRow>(
    `SELECT id, user_id, company_id, public_key, counter, transports, device_type,
            backed_up, created_at, last_used_at, revoked_at
     FROM webauthn_credentials WHERE id = ?`,
    [id],
  );
  return row ? mapCredential(row) : null;
}

export async function getActiveCredentialForUser(
  userId: string,
): Promise<WebAuthnCredentialRecord | null> {
  const row = await getOne<CredentialRow>(
    `SELECT id, user_id, company_id, public_key, counter, transports, device_type,
            backed_up, created_at, last_used_at, revoked_at
     FROM webauthn_credentials
     WHERE user_id = ? AND revoked_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId],
  );
  return row ? mapCredential(row) : null;
}

export async function countActiveCredentialsForUser(userId: string): Promise<number> {
  const row = await getOne<{ count: number | bigint }>(
    `SELECT COUNT(*) AS count FROM webauthn_credentials
     WHERE user_id = ? AND revoked_at IS NULL`,
    [userId],
  );
  return asNumber(row?.count ?? 0);
}

export async function updateCredentialUsage(id: string, counter: number, lastUsedAt: string) {
  await run(`UPDATE webauthn_credentials SET counter = ?, last_used_at = ? WHERE id = ?`, [
    counter,
    lastUsedAt,
    id,
  ]);
}

export async function revokeCredentialsForUser(userId: string, revokedAt = nowIso()) {
  await run(
    `UPDATE webauthn_credentials
     SET revoked_at = ?
     WHERE user_id = ? AND revoked_at IS NULL`,
    [revokedAt, userId],
  );
}

export async function insertInvitation(invitation: Invitation) {
  await run(
    `INSERT INTO registration_invitations (
       id, company_id, user_id, token_hash, expires_at, used_at, created_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      invitation.id,
      invitation.companyId,
      invitation.userId,
      invitation.tokenHash,
      invitation.expiresAt,
      invitation.usedAt,
      invitation.createdAt,
    ],
  );
}

export async function getInvitationByTokenHash(tokenHash: string): Promise<Invitation | null> {
  const row = await getOne<InvitationRow>(
    `SELECT id, company_id, user_id, token_hash, expires_at, used_at, created_at
     FROM registration_invitations WHERE token_hash = ?`,
    [tokenHash],
  );
  return row ? mapInvitation(row) : null;
}

export async function getInvitationById(id: string): Promise<Invitation | null> {
  const row = await getOne<InvitationRow>(
    `SELECT id, company_id, user_id, token_hash, expires_at, used_at, created_at
     FROM registration_invitations WHERE id = ?`,
    [id],
  );
  return row ? mapInvitation(row) : null;
}

export async function getLatestUnusedInvitation(userId: string): Promise<Invitation | null> {
  const row = await getOne<InvitationRow>(
    `SELECT id, company_id, user_id, token_hash, expires_at, used_at, created_at
     FROM registration_invitations
     WHERE user_id = ? AND used_at IS NULL
     ORDER BY created_at DESC
     LIMIT 1`,
    [userId],
  );
  return row ? mapInvitation(row) : null;
}

export async function markInvitationUsed(id: string, usedAt = nowIso()) {
  await run(`UPDATE registration_invitations SET used_at = ? WHERE id = ?`, [usedAt, id]);
}

export async function invalidateUnusedInvitations(userId: string, usedAt = nowIso()) {
  await run(
    `UPDATE registration_invitations
     SET used_at = ?
     WHERE user_id = ? AND used_at IS NULL`,
    [usedAt, userId],
  );
}

export async function insertChallenge(row: {
  id: string;
  challenge: string;
  type: "registration" | "authentication";
  invitationId?: string | null;
  expiresAt: string;
  createdAt: string;
}) {
  await run(
    `INSERT INTO webauthn_challenges (id, challenge, type, invitation_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.challenge,
      row.type,
      row.invitationId ?? null,
      row.expiresAt,
      row.createdAt,
    ],
  );
}

export async function getChallengeById(id: string) {
  const row = await getOne<ChallengeRow>(
    `SELECT id, challenge, type, invitation_id, expires_at, created_at
     FROM webauthn_challenges WHERE id = ?`,
    [id],
  );
  if (!row) return null;
  return {
    id: row.id,
    challenge: row.challenge,
    type: row.type,
    invitationId: row.invitation_id,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
  };
}

export async function deleteChallenge(id: string) {
  await run(`DELETE FROM webauthn_challenges WHERE id = ?`, [id]);
}

export async function insertSession(session: SessionRecord) {
  await run(
    `INSERT INTO sessions (id, token_hash, role, user_id, company_id, expires_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      session.id,
      session.tokenHash,
      session.role,
      session.userId,
      session.companyId,
      session.expiresAt,
      session.createdAt,
    ],
  );
}

export async function getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
  const row = await getOne<SessionRow>(
    `SELECT id, token_hash, role, user_id, company_id, expires_at, created_at
     FROM sessions WHERE token_hash = ?`,
    [tokenHash],
  );
  return row ? mapSession(row) : null;
}

export async function deleteSessionByTokenHash(tokenHash: string) {
  await run(`DELETE FROM sessions WHERE token_hash = ?`, [tokenHash]);
}

export async function deleteSessionsForUser(userId: string) {
  await run(`DELETE FROM sessions WHERE user_id = ?`, [userId]);
}

export async function lastCredentialUsedAt(userId: string): Promise<string | null> {
  const row = await getOne<{ last_used_at: string | null }>(
    `SELECT last_used_at FROM webauthn_credentials
     WHERE user_id = ?
     ORDER BY last_used_at IS NULL, last_used_at DESC
     LIMIT 1`,
    [userId],
  );
  return row?.last_used_at ?? null;
}
