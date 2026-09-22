import { ENV_TEST_USER_ID, getAuthConfig } from "./config";
import { addDaysIso, addHoursIso, hashToken, nowIso, randomToken, safeEqualString } from "./crypto";
import { AuthError } from "./errors";
import { signSessionCookie, verifySessionCookie } from "./sessionCookie";
import * as store from "./store";
import type {
  AuthSession,
  Company,
  CompanySummary,
  Invitation,
  SessionRole,
  User,
  UserStatus,
  UserSummary,
  WebAuthnCredentialRecord,
} from "./types";

/**
 * Resolve the single company for this deployment.
 * Creates one from COMPANY_NAME / SEAT_LIMIT if the database is empty.
 */
export async function ensureTenantCompany(): Promise<Company> {
  const existing = await store.getTenantCompany();
  if (existing) return existing;

  const config = getAuthConfig();
  const timestamp = nowIso();
  const company: Company = {
    id: crypto.randomUUID(),
    name: config.companyName,
    seatLimit: config.seatLimit,
    status: "active",
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await store.insertCompany(company);
  return company;
}

export async function updateTenant(input: {
  name?: string;
  seatLimit?: number;
}): Promise<Company> {
  const company = await ensureTenantCompany();

  const name = input.name !== undefined ? input.name.trim() : company.name;
  if (!name) throw new AuthError("Company name is required.");

  const seatLimit = input.seatLimit ?? company.seatLimit;
  if (!Number.isInteger(seatLimit) || seatLimit < 1) {
    throw new AuthError("Seat limit must be a positive integer.");
  }

  const allocated = await store.countUsersForCompany(company.id);
  if (seatLimit < allocated) {
    throw new AuthError(
      `Seat limit cannot be lower than currently allocated seats (${allocated}).`,
    );
  }

  const updated: Company = {
    ...company,
    name,
    seatLimit,
    status: "active",
    updatedAt: nowIso(),
  };
  await store.updateCompanyRow(updated);
  return updated;
}

async function toCompanySummary(company: Company): Promise<CompanySummary> {
  return {
    ...company,
    allocatedSeats: await store.countUsersForCompany(company.id),
    registeredSeats: await store.countRegisteredUsersForCompany(company.id),
  };
}

export async function getTenantSummary(): Promise<CompanySummary> {
  const company = await ensureTenantCompany();
  return toCompanySummary(company);
}

async function toUserSummary(user: User): Promise<UserSummary> {
  const invitation = await store.getLatestUnusedInvitation(user.id);
  return {
    ...user,
    hasActiveCredential: (await store.countActiveCredentialsForUser(user.id)) > 0,
    lastUsedAt: await store.lastCredentialUsedAt(user.id),
    pendingInvitationExpiresAt: invitation?.usedAt ? null : (invitation?.expiresAt ?? null),
  };
}

export async function getTenantWithUsers(): Promise<{
  company: CompanySummary;
  users: UserSummary[];
}> {
  const company = await ensureTenantCompany();
  const users = await store.listUsersForCompany(company.id);
  return {
    company: await toCompanySummary(company),
    users: await Promise.all(users.map(toUserSummary)),
  };
}

export async function createUser(input: { name: string }): Promise<User> {
  const name = input.name.trim();
  if (!name) throw new AuthError("User name is required.");

  const company = await ensureTenantCompany();
  if (company.status !== "active") {
    throw new AuthError("Company is disabled.", 403, "COMPANY_DISABLED");
  }

  const allocated = await store.countUsersForCompany(company.id);
  if (allocated >= company.seatLimit) {
    throw new AuthError(
      `Seat limit reached (${company.seatLimit}).`,
      409,
      "SEAT_LIMIT",
    );
  }

  const timestamp = nowIso();
  const user: User = {
    id: crypto.randomUUID(),
    companyId: company.id,
    name,
    status: "pending",
    webauthnUserId: randomToken(32),
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await store.insertUser(user);
  return user;
}

export async function updateUser(
  id: string,
  input: { name?: string; status?: UserStatus },
): Promise<User> {
  const user = await store.getUserById(id);
  if (!user) throw new AuthError("User not found.", 404, "NOT_FOUND");

  const name = input.name !== undefined ? input.name.trim() : user.name;
  if (!name) throw new AuthError("User name is required.");

  let status = user.status;
  if (input.status) {
    if (input.status !== "pending" && input.status !== "active" && input.status !== "revoked") {
      throw new AuthError("Invalid user status.");
    }
    status = input.status;
  }

  if (status === "revoked" && user.status !== "revoked") {
    await store.revokeCredentialsForUser(user.id);
    await store.invalidateUnusedInvitations(user.id);
    await store.deleteSessionsForUser(user.id);
  }

  const updated: User = {
    ...user,
    name,
    status,
    updatedAt: nowIso(),
  };
  await store.updateUserRow(updated);
  return updated;
}

export async function revokeUser(id: string): Promise<User> {
  return updateUser(id, { status: "revoked" });
}

/** Re-enable a revoked user so they can be invited again. */
export async function restoreUser(id: string): Promise<User> {
  return updateUser(id, { status: "pending" });
}

async function requireUsableInvitationContext(invitation: Invitation) {
  if (invitation.usedAt) {
    throw new AuthError("Invitation has already been used.", 410, "INVITE_USED");
  }
  if (Date.parse(invitation.expiresAt) <= Date.now()) {
    throw new AuthError("Invitation has expired.", 410, "INVITE_EXPIRED");
  }

  const company = await store.getCompanyById(invitation.companyId);
  if (!company) throw new AuthError("Company not found.", 404, "NOT_FOUND");
  if (company.status !== "active") {
    throw new AuthError("Company is disabled.", 403, "COMPANY_DISABLED");
  }

  const user = await store.getUserById(invitation.userId);
  if (!user) throw new AuthError("User not found.", 404, "NOT_FOUND");
  if (user.status === "revoked") {
    throw new AuthError("User has been revoked.", 403, "USER_REVOKED");
  }

  return { company, user };
}

export async function lookupInvitation(rawToken: string): Promise<{
  invitation: Invitation;
  company: Company;
  user: User;
}> {
  const token = rawToken.trim();
  if (!token) throw new AuthError("Invitation token is required.", 400, "INVALID_INVITE");

  const invitation = await store.getInvitationByTokenHash(hashToken(token));
  if (!invitation) {
    throw new AuthError("Invitation is invalid.", 404, "INVALID_INVITE");
  }

  const { company, user } = await requireUsableInvitationContext(invitation);
  return { invitation, company, user };
}

export async function createInvitation(userId: string): Promise<{
  invitation: Invitation;
  rawToken: string;
  url: string;
}> {
  const user = await store.getUserById(userId);
  if (!user) throw new AuthError("User not found.", 404, "NOT_FOUND");
  if (user.status === "revoked") {
    throw new AuthError("User has been revoked.", 403, "USER_REVOKED");
  }

  const company = await store.getCompanyById(user.companyId);
  if (!company) throw new AuthError("Company not found.", 404, "NOT_FOUND");
  if (company.status !== "active") {
    throw new AuthError("Company is disabled.", 403, "COMPANY_DISABLED");
  }

  if ((await store.countActiveCredentialsForUser(user.id)) > 0) {
    throw new AuthError(
      "This user already has a registered device. Use replace device instead.",
      409,
      "CREDENTIAL_EXISTS",
    );
  }

  await store.invalidateUnusedInvitations(user.id);

  const config = getAuthConfig();
  const rawToken = randomToken(32);
  const timestamp = nowIso();
  const invitation: Invitation = {
    id: crypto.randomUUID(),
    companyId: user.companyId,
    userId: user.id,
    tokenHash: hashToken(rawToken),
    expiresAt: addHoursIso(config.invitationTtlHours),
    usedAt: null,
    createdAt: timestamp,
  };
  await store.insertInvitation(invitation);

  return {
    invitation,
    rawToken,
    url: `${config.origin}/register/${rawToken}`,
  };
}

export async function replaceUserDevice(userId: string): Promise<{
  invitation: Invitation;
  rawToken: string;
  url: string;
}> {
  const user = await store.getUserById(userId);
  if (!user) throw new AuthError("User not found.", 404, "NOT_FOUND");
  if (user.status === "revoked") {
    throw new AuthError("User has been revoked.", 403, "USER_REVOKED");
  }

  await store.revokeCredentialsForUser(user.id);
  await store.deleteSessionsForUser(user.id);
  await store.updateUserRow({
    id: user.id,
    name: user.name,
    status: "pending",
    updatedAt: nowIso(),
  });

  return createInvitation(user.id);
}

export async function revokeUserCredential(userId: string): Promise<User> {
  const user = await store.getUserById(userId);
  if (!user) throw new AuthError("User not found.", 404, "NOT_FOUND");

  await store.revokeCredentialsForUser(user.id);
  await store.deleteSessionsForUser(user.id);
  await store.invalidateUnusedInvitations(user.id);

  const updated: User = {
    ...user,
    status: user.status === "revoked" ? "revoked" : "pending",
    updatedAt: nowIso(),
  };
  await store.updateUserRow(updated);
  return updated;
}

export type VerifiedRegistrationCredential = {
  id: string;
  publicKey: Uint8Array;
  counter: number;
  transports?: string[];
  deviceType?: string;
  backedUp?: boolean;
};

export async function completeRegistration(input: {
  rawToken: string;
  credential: VerifiedRegistrationCredential;
}): Promise<{ user: User; company: Company; sessionToken: string }> {
  const { invitation, company, user } = await lookupInvitation(input.rawToken);

  if ((await store.countActiveCredentialsForUser(user.id)) > 0) {
    throw new AuthError("This user already has a registered device.", 409, "CREDENTIAL_EXISTS");
  }

  if (await store.getCredentialById(input.credential.id)) {
    throw new AuthError("This authenticator is already registered.", 409, "CREDENTIAL_EXISTS");
  }

  const allocated = await store.countUsersForCompany(company.id);
  if (allocated > company.seatLimit) {
    throw new AuthError(
      `Seat limit reached (${company.seatLimit}).`,
      409,
      "SEAT_LIMIT",
    );
  }

  await store.insertCredential({
    id: input.credential.id,
    userId: user.id,
    companyId: company.id,
    publicKey: input.credential.publicKey,
    counter: input.credential.counter,
    transports: input.credential.transports,
    deviceType: input.credential.deviceType,
    backedUp: Boolean(input.credential.backedUp),
    createdAt: nowIso(),
  });

  await store.markInvitationUsed(invitation.id);
  await store.updateUserRow({
    id: user.id,
    name: user.name,
    status: "active",
    updatedAt: nowIso(),
  });

  const sessionToken = await createSession({
    role: "user",
    userId: user.id,
    companyId: company.id,
    userName: user.name,
    companyName: company.name,
  });

  return {
    user: { ...user, status: "active" },
    company,
    sessionToken,
  };
}

export async function getActiveCredentialForAuthentication(
  credentialId: string,
): Promise<{
  credential: WebAuthnCredentialRecord;
  user: User;
  company: Company;
}> {
  const credential = await store.getCredentialById(credentialId);
  if (!credential || credential.revokedAt) {
    throw new AuthError("Unknown or revoked authenticator.", 401, "AUTH_FAILED");
  }

  const user = await store.getUserById(credential.userId);
  if (!user || user.status !== "active") {
    throw new AuthError("User is not allowed to sign in.", 403, "USER_INACTIVE");
  }

  const company = await store.getCompanyById(credential.companyId);
  if (!company || company.status !== "active") {
    throw new AuthError("Company is disabled.", 403, "COMPANY_DISABLED");
  }

  return { credential, user, company };
}

export async function completeAuthentication(input: {
  credentialId: string;
  newCounter: number;
}): Promise<{ user: User; company: Company; sessionToken: string }> {
  const { credential, user, company } = await getActiveCredentialForAuthentication(
    input.credentialId,
  );

  await store.updateCredentialUsage(credential.id, input.newCounter, nowIso());

  const sessionToken = await createSession({
    role: "user",
    userId: user.id,
    companyId: company.id,
    userName: user.name,
    companyName: company.name,
  });

  return { user, company, sessionToken };
}

export function verifyAdminCredentials(identifier: string, password: string) {
  const config = getAuthConfig();
  if (!config.adminUser || !config.adminPassword) {
    throw new AuthError("Admin login is not configured.", 500, "ADMIN_UNCONFIGURED");
  }

  const userOk = safeEqualString(identifier.trim(), config.adminUser);
  const passOk = safeEqualString(password, config.adminPassword);
  if (!userOk || !passOk) {
    throw new AuthError("Invalid credentials.", 401, "AUTH_FAILED");
  }
}

/** Whether env test-user password login is configured and not past TEST_USER_EXPIRES. */
export function isEnvTestUserActive(now = new Date()): boolean {
  const config = getAuthConfig();
  if (!config.testUser || !config.testPassword) return false;
  if (config.testUserExpiresAt) {
    const exp = Date.parse(config.testUserExpiresAt);
    if (!Number.isFinite(exp) || exp <= now.getTime()) return false;
  }
  return true;
}

export function verifyTestUserCredentials(identifier: string, password: string) {
  const config = getAuthConfig();
  if (!isEnvTestUserActive()) {
    throw new AuthError(
      "Test user login is not available or has expired.",
      401,
      "TEST_USER_UNAVAILABLE",
    );
  }

  const userOk = safeEqualString(identifier.trim(), config.testUser);
  const passOk = safeEqualString(password, config.testPassword);
  if (!userOk || !passOk) {
    throw new AuthError("Invalid credentials.", 401, "AUTH_FAILED");
  }
}

/**
 * Create a DB session row and return a signed cookie value for the browser.
 * The cookie is what `proxy.ts` verifies; the DB row is what API routes trust for revocation.
 */
export async function createSession(input: {
  role: SessionRole;
  userId?: string | null;
  companyId?: string | null;
  userName?: string | null;
  companyName?: string | null;
  /** Optional absolute expiry (ISO). Defaults to SESSION_TTL_DAYS from now. */
  expiresAt?: string;
}): Promise<string> {
  const config = getAuthConfig();
  const rawToken = randomToken(32);
  const sessionId = crypto.randomUUID();
  const expiresAt = input.expiresAt ?? addDaysIso(config.sessionTtlDays);
  await store.insertSession({
    id: sessionId,
    tokenHash: hashToken(rawToken),
    role: input.role,
    userId: input.userId ?? null,
    companyId: input.companyId ?? null,
    expiresAt,
    createdAt: nowIso(),
  });

  return signSessionCookie({
    v: 1,
    tok: rawToken,
    id: sessionId,
    role: input.role,
    userId: input.userId ?? null,
    companyId: input.companyId ?? null,
    userName: input.userName ?? null,
    companyName: input.companyName ?? null,
    exp: expiresAt,
  });
}

/**
 * Ensure a DB user row exists for the env test login (sessions.user_id has a FK).
 * Does not create a WebAuthn credential — getSession skips that check for this id.
 */
async function ensureEnvTestUser(company: Company): Promise<User> {
  const config = getAuthConfig();
  const existing = await store.getUserById(ENV_TEST_USER_ID);
  if (existing) {
    if (existing.companyId !== company.id || existing.status !== "active") {
      // Keep login working even if the row was moved/revoked: recreate is awkward with FK;
      // prefer updating via store if needed. For now require active same-company row.
      if (existing.status !== "active") {
        throw new AuthError(
          "Test user is disabled in the database. Ask an admin to reactivate it, or clear the env-test-user row.",
          403,
          "TEST_USER_DISABLED",
        );
      }
    }
    return existing;
  }

  const timestamp = nowIso();
  const user: User = {
    id: ENV_TEST_USER_ID,
    companyId: company.id,
    name: config.testUser || "Test User",
    status: "active",
    webauthnUserId: `env-test-${ENV_TEST_USER_ID}`,
    createdAt: timestamp,
    updatedAt: timestamp,
  };
  await store.insertUser(user);
  return user;
}

/**
 * Password session for the env test user (submittal rights only, never admin).
 * Call {@link verifyTestUserCredentials} with the submitted password first.
 */
export async function createTestUserSession(): Promise<string> {
  if (!isEnvTestUserActive()) {
    throw new AuthError(
      "Test user login is not available or has expired.",
      401,
      "TEST_USER_UNAVAILABLE",
    );
  }
  const config = getAuthConfig();
  const company = await ensureTenantCompany();
  await ensureEnvTestUser(company);

  let expiresAt = addDaysIso(config.sessionTtlDays);
  if (config.testUserExpiresAt) {
    const testExp = Date.parse(config.testUserExpiresAt);
    const sessionExp = Date.parse(expiresAt);
    if (Number.isFinite(testExp) && testExp < sessionExp) {
      expiresAt = new Date(testExp).toISOString();
    }
  }

  return createSession({
    role: "user",
    userId: ENV_TEST_USER_ID,
    companyId: company.id,
    userName: config.testUser,
    companyName: company.name,
    expiresAt,
  });
}

/**
 * Validate a session cookie against the database (signature + active user/company/credentials).
 * Prefer this for API authorization. The Edge proxy only checks the signature.
 */
export async function getSession(rawCookie: string | undefined | null): Promise<AuthSession | null> {
  const payload = await verifySessionCookie(rawCookie);
  if (!payload) return null;

  const record = await store.getSessionByTokenHash(hashToken(payload.tok));
  if (!record) return null;
  if (Date.parse(record.expiresAt) <= Date.now()) {
    await store.deleteSessionByTokenHash(record.tokenHash);
    return null;
  }

  let userName: string | null = payload.userName;
  let companyName: string | null = payload.companyName;

  if (record.role === "user") {
    if (!record.userId || !record.companyId) return null;

    // Env password test user — no WebAuthn credential required.
    if (record.userId === ENV_TEST_USER_ID) {
      if (!isEnvTestUserActive()) {
        await store.deleteSessionByTokenHash(record.tokenHash);
        return null;
      }
      const company = await store.getCompanyById(record.companyId);
      if (!company || company.status !== "active") {
        await store.deleteSessionByTokenHash(record.tokenHash);
        return null;
      }
      userName = getAuthConfig().testUser || payload.userName;
      companyName = company.name;
    } else {
      const user = await store.getUserById(record.userId);
      const company = await store.getCompanyById(record.companyId);
      if (!user || user.status !== "active") {
        await store.deleteSessionByTokenHash(record.tokenHash);
        return null;
      }
      if (!company || company.status !== "active") {
        await store.deleteSessionByTokenHash(record.tokenHash);
        return null;
      }
      if ((await store.countActiveCredentialsForUser(user.id)) === 0) {
        await store.deleteSessionByTokenHash(record.tokenHash);
        return null;
      }
      userName = user.name;
      companyName = company.name;
    }
  }

  return {
    id: record.id,
    role: record.role,
    userId: record.userId,
    companyId: record.companyId,
    userName,
    companyName,
    expiresAt: record.expiresAt,
  };
}

export async function destroySession(rawCookie: string | undefined | null) {
  if (!rawCookie) return;
  const payload = await verifySessionCookie(rawCookie);
  if (!payload) return;
  await store.deleteSessionByTokenHash(hashToken(payload.tok));
}

export async function createAdminSession(): Promise<string> {
  return createSession({ role: "admin" });
}
