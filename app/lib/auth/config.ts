/**
 * Auth configuration from environment variables.
 *
 * Local development can run without Turso (file SQLite) and without SESSION_SECRET
 * (a non-production fallback is used). Vercel Preview/Production must set
 * SESSION_SECRET and usually TURSO_* for a durable database.
 */
function requiredPositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Stable id for env password test sessions (not a DB user row). */
export const ENV_TEST_USER_ID = "env-test-user";

export function getAuthConfig() {
  const rpID = process.env.WEBAUTHN_RP_ID?.trim() || "localhost";
  // Strip trailing slashes so invite URLs and WebAuthn origin checks stay consistent.
  const origin = (process.env.WEBAUTHN_ORIGIN?.trim() || "http://localhost:3000").replace(
    /\/+$/,
    "",
  );
  const rpName = process.env.WEBAUTHN_RP_NAME?.trim() || "Submittal Go";
  const tursoUrl = process.env.TURSO_DATABASE_URL?.trim() || "";
  const tursoAuthToken = process.env.TURSO_AUTH_TOKEN?.trim() || "";
  const sessionSecret =
    process.env.SESSION_SECRET?.trim() ||
    (process.env.NODE_ENV === "production" ? "" : "dev-only-session-secret-change-me");

  return {
    /** WebAuthn relying-party ID — hostname only (e.g. example.com). */
    rpID,
    /** Full origin used for WebAuthn and invitation links (e.g. https://example.com). */
    origin,
    rpName,
    invitationTtlHours: requiredPositiveInt(process.env.INVITATION_TTL_HOURS, 72),
    sessionTtlDays: requiredPositiveInt(process.env.SESSION_TTL_DAYS, 30),
    challengeTtlMinutes: 5,
    /** Local SQLite path when TURSO_DATABASE_URL is unset. */
    sqlitePath: process.env.SQLITE_PATH?.trim() || "data/auth.sqlite",
    tursoUrl,
    tursoAuthToken,
    /** HMAC secret for signing session cookies. Required in production. */
    sessionSecret,
    /** Single-tenant company name for this deployment (cloned per customer). */
    companyName: process.env.COMPANY_NAME?.trim() || "Default Company",
    /** Max user seats for this deployment. */
    seatLimit: requiredPositiveInt(process.env.SEAT_LIMIT, 10),
    adminUser: process.env.ADMIN_USER?.trim() || "",
    adminPassword: process.env.ADMIN_PASSWORD ?? "",
    /** Temporary password login for demos (role=user, no admin). */
    testUser: process.env.TEST_USER?.trim() || "",
    testPassword: process.env.TEST_PASSWORD ?? "",
    /** ISO timestamp after which test login is rejected. */
    testUserExpiresAt: process.env.TEST_USER_EXPIRES?.trim() || "",
    sessionCookie: "sm_session",
    challengeCookie: "sm_wa_challenge",
    cookieSecure: process.env.NODE_ENV === "production",
  };
}

export const SESSION_COOKIE = "sm_session";
export const CHALLENGE_COOKIE = "sm_wa_challenge";
