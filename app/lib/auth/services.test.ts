import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, test } from "node:test";
import { hashToken, nowIso } from "./crypto";
import { AuthError } from "./errors";
import {
  completeAuthentication,
  completeRegistration,
  createAdminSession,
  createInvitation,
  createUser,
  destroySession,
  ensureTenantCompany,
  getActiveCredentialForAuthentication,
  getSession,
  lookupInvitation,
  replaceUserDevice,
  revokeUser,
  revokeUserCredential,
  restoreUser,
  updateTenant,
  verifyAdminCredentials,
} from "./services";
import * as store from "./store";
import { openMemoryDb, resetDbForTests, setDbForTests } from "../db";

process.env.ADMIN_USER = "provider";
process.env.ADMIN_PASSWORD = "provider-secret";
process.env.WEBAUTHN_RP_ID = "localhost";
process.env.WEBAUTHN_ORIGIN = "http://localhost:3000";
process.env.INVITATION_TTL_HOURS = "72";
process.env.SESSION_SECRET = "test-session-secret";
process.env.COMPANY_NAME = "Company ABC";
process.env.SEAT_LIMIT = "3";

function fakeCredential(id: string, counter = 0) {
  return {
    id,
    publicKey: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    counter,
    transports: ["internal"],
    deviceType: "singleDevice",
    backedUp: false,
  };
}

async function setupCompanyWithSeats(names: string[], seatLimit = 3) {
  const company = await ensureTenantCompany();
  await updateTenant({ name: "Company ABC", seatLimit });
  const users = [];
  for (const name of names) {
    users.push(await createUser({ name }));
  }
  return { company: await ensureTenantCompany(), users };
}

describe("WebAuthn seat authentication", () => {
  beforeEach(async () => {
    await setDbForTests(openMemoryDb());
  });

  afterEach(async () => {
    await resetDbForTests();
  });

  test("Test 1 — first user can register and receive a session", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const invite = await createInvitation(users[0].id);
    const result = await completeRegistration({
      rawToken: invite.rawToken,
      credential: fakeCredential("cred-a"),
    });

    assert.equal(result.user.name, "Employee A");
    assert.equal(result.user.status, "active");
    const session = await getSession(result.sessionToken);
    assert.ok(session);
    assert.equal(session.role, "user");
    assert.equal(session.userName, "Employee A");
    assert.equal(session.companyName, "Company ABC");
  });

  test("Test 2 — three users can register and authenticate", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A", "Employee B", "Employee C"]);
    const sessions = [];
    for (const [index, user] of users.entries()) {
      const invite = await createInvitation(user.id);
      const registered = await completeRegistration({
        rawToken: invite.rawToken,
        credential: fakeCredential(`cred-${index}`),
      });
      const authenticated = await completeAuthentication({
        credentialId: `cred-${index}`,
        newCounter: 1,
      });
      sessions.push({ registered, authenticated });
    }

    assert.equal(sessions.length, 3);
    for (const item of sessions) {
      assert.ok(await getSession(item.registered.sessionToken));
      assert.ok(await getSession(item.authenticated.sessionToken));
    }
  });

  test("Test 3 — fourth seat is rejected by the backend", async () => {
    await setupCompanyWithSeats(["Employee A", "Employee B", "Employee C"]);
    await assert.rejects(
      () => createUser({ name: "Employee D" }),
      (error: unknown) =>
        error instanceof AuthError && error.code === "SEAT_LIMIT" && error.status === 409,
    );
  });

  test("Test 4 — unknown device/credential cannot authenticate", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const invite = await createInvitation(users[0].id);
    await completeRegistration({
      rawToken: invite.rawToken,
      credential: fakeCredential("cred-a"),
    });

    await assert.rejects(
      () => getActiveCredentialForAuthentication("cred-employee-d"),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
    await assert.rejects(
      () => completeAuthentication({ credentialId: "cred-employee-d", newCounter: 1 }),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
  });

  test("Test 5 — revoked user cannot authenticate", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const invite = await createInvitation(users[0].id);
    const registered = await completeRegistration({
      rawToken: invite.rawToken,
      credential: fakeCredential("cred-a"),
    });
    assert.ok(await getSession(registered.sessionToken));

    await revokeUser(users[0].id);

    assert.equal(await getSession(registered.sessionToken), null);
    await assert.rejects(
      () => completeAuthentication({ credentialId: "cred-a", newCounter: 2 }),
      (error: unknown) =>
        error instanceof AuthError && (error.status === 401 || error.status === 403),
    );
  });

  test("Test 6 — replacement device works and old credential does not", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const firstInvite = await createInvitation(users[0].id);
    await completeRegistration({
      rawToken: firstInvite.rawToken,
      credential: fakeCredential("cred-old"),
    });

    const replacement = await replaceUserDevice(users[0].id);
    await assert.rejects(
      () => completeAuthentication({ credentialId: "cred-old", newCounter: 2 }),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );

    const registered = await completeRegistration({
      rawToken: replacement.rawToken,
      credential: fakeCredential("cred-new"),
    });
    const authenticated = await completeAuthentication({
      credentialId: "cred-new",
      newCounter: 1,
    });
    assert.ok(await getSession(registered.sessionToken));
    assert.ok(await getSession(authenticated.sessionToken));
    await assert.rejects(
      () => completeAuthentication({ credentialId: "cred-old", newCounter: 3 }),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
  });

  test("Test 7 — invitation cannot be reused after successful registration", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const invite = await createInvitation(users[0].id);
    await completeRegistration({
      rawToken: invite.rawToken,
      credential: fakeCredential("cred-a"),
    });

    await assert.rejects(
      () => lookupInvitation(invite.rawToken),
      (error: unknown) => error instanceof AuthError && error.code === "INVITE_USED",
    );
    await assert.rejects(
      () =>
        completeRegistration({
          rawToken: invite.rawToken,
          credential: fakeCredential("cred-a-again"),
        }),
      (error: unknown) => error instanceof AuthError && error.code === "INVITE_USED",
    );
  });

  test("Test 8 — expired invitation is rejected", async () => {
    const { company, users } = await setupCompanyWithSeats(["Employee A"]);
    const rawToken = "expired-token-value";
    await store.insertInvitation({
      id: crypto.randomUUID(),
      companyId: company.id,
      userId: users[0].id,
      tokenHash: hashToken(rawToken),
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
      usedAt: null,
      createdAt: nowIso(),
    });

    await assert.rejects(
      () => lookupInvitation(rawToken),
      (error: unknown) => error instanceof AuthError && error.code === "INVITE_EXPIRED",
    );
  });

  test("Test 9 — registration APIs require a valid invitation", async () => {
    await assert.rejects(
      () => lookupInvitation(""),
      (error: unknown) => error instanceof AuthError && error.code === "INVALID_INVITE",
    );
    await assert.rejects(
      () => lookupInvitation("not-a-real-invitation"),
      (error: unknown) => error instanceof AuthError && error.code === "INVALID_INVITE",
    );
    await assert.rejects(
      () =>
        completeRegistration({
          rawToken: "not-a-real-invitation",
          credential: fakeCredential("cred-bypass"),
        }),
      (error: unknown) => error instanceof AuthError && error.code === "INVALID_INVITE",
    );
  });

  test("Test 10 — seat limit cannot be bypassed by repeating create-user", async () => {
    const { company } = await setupCompanyWithSeats(["Employee A", "Employee B", "Employee C"]);
    for (let i = 0; i < 5; i += 1) {
      await assert.rejects(
        () => createUser({ name: `Extra ${i}` }),
        (error: unknown) => error instanceof AuthError && error.code === "SEAT_LIMIT",
      );
    }
    assert.equal(await store.countUsersForCompany(company.id), 3);
  });

  test("invitation token is stored hashed, not in plaintext", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const invite = await createInvitation(users[0].id);
    assert.equal(await store.getInvitationByTokenHash(invite.rawToken), null);
    assert.ok(await store.getInvitationByTokenHash(hashToken(invite.rawToken)));
    assert.notEqual(invite.invitation.tokenHash, invite.rawToken);
  });

  test("revoked credential cannot authenticate even if user remains", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    const invite = await createInvitation(users[0].id);
    await completeRegistration({
      rawToken: invite.rawToken,
      credential: fakeCredential("cred-a"),
    });
    await revokeUserCredential(users[0].id);
    await assert.rejects(
      () => completeAuthentication({ credentialId: "cred-a", newCounter: 2 }),
      (error: unknown) => error instanceof AuthError && error.status === 401,
    );
  });

  test("restored user can be invited again", async () => {
    const { users } = await setupCompanyWithSeats(["Employee A"]);
    await revokeUser(users[0].id);
    const restored = await restoreUser(users[0].id);
    assert.equal(restored.status, "pending");
    const invite = await createInvitation(users[0].id);
    assert.ok(invite.url.includes("/register/"));
  });

  test("seat limit cannot be lowered below allocated seats", async () => {
    await setupCompanyWithSeats(["Employee A", "Employee B"]);
    await assert.rejects(
      () => updateTenant({ seatLimit: 1 }),
      (error: unknown) => error instanceof AuthError,
    );
    const updated = await updateTenant({ seatLimit: 5 });
    assert.equal(updated.seatLimit, 5);
  });

  test("deployment has exactly one tenant company", async () => {
    const first = await ensureTenantCompany();
    const second = await ensureTenantCompany();
    assert.equal(first.id, second.id);
    assert.equal(await store.countCompanies(), 1);
  });

  test("admin credentials are env-based and sessions can be destroyed", async () => {
    assert.throws(() => verifyAdminCredentials("wrong", "nope"), AuthError);
    verifyAdminCredentials("provider", "provider-secret");
    const token = await createAdminSession();
    const session = await getSession(token);
    assert.ok(session);
    assert.equal(session.role, "admin");
    await destroySession(token);
    assert.equal(await getSession(token), null);
  });
});
