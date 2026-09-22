import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { getAuthConfig } from "./config";
import { addMinutesIso, nowIso, randomToken } from "./crypto";
import { AuthError } from "./errors";
import {
  completeAuthentication,
  completeRegistration,
  getActiveCredentialForAuthentication,
  lookupInvitation,
  type VerifiedRegistrationCredential,
} from "./services";
import * as store from "./store";

function toArrayBufferBytes(value: Uint8Array): Uint8Array<ArrayBuffer> {
  const copy = new Uint8Array(value.byteLength);
  copy.set(value);
  return copy;
}

function isoToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  return toArrayBufferBytes(new Uint8Array(Buffer.from(value, "base64url")));
}

export async function beginRegistration(rawToken: string): Promise<{
  challengeId: string;
  options: PublicKeyCredentialCreationOptionsJSON;
}> {
  const { invitation, user } = await lookupInvitation(rawToken);
  if ((await store.countActiveCredentialsForUser(user.id)) > 0) {
    throw new AuthError("This user already has a registered device.", 409, "CREDENTIAL_EXISTS");
  }

  const config = getAuthConfig();
  const options = await generateRegistrationOptions({
    rpName: config.rpName,
    rpID: config.rpID,
    userName: user.name,
    userDisplayName: user.name,
    userID: isoToUint8Array(user.webauthnUserId),
    attestationType: "none",
    authenticatorSelection: {
      residentKey: "required",
      userVerification: "preferred",
    },
  });

  const challengeId = randomToken(24);
  await store.insertChallenge({
    id: challengeId,
    challenge: options.challenge,
    type: "registration",
    invitationId: invitation.id,
    expiresAt: addMinutesIso(config.challengeTtlMinutes),
    createdAt: nowIso(),
  });

  return { challengeId, options };
}

export async function finishRegistration(input: {
  rawToken: string;
  challengeId: string | undefined;
  response: RegistrationResponseJSON;
}): Promise<{ sessionToken: string }> {
  const { invitation } = await lookupInvitation(input.rawToken);

  if (!input.challengeId) {
    throw new AuthError("Registration challenge is missing.", 400, "CHALLENGE_MISSING");
  }
  const challenge = await store.getChallengeById(input.challengeId);
  await store.deleteChallenge(input.challengeId);

  if (!challenge || challenge.type !== "registration") {
    throw new AuthError("Registration challenge is invalid.", 400, "CHALLENGE_INVALID");
  }
  if (challenge.invitationId !== invitation.id) {
    throw new AuthError("Registration challenge is invalid.", 400, "CHALLENGE_INVALID");
  }
  if (Date.parse(challenge.expiresAt) <= Date.now()) {
    throw new AuthError("Registration challenge has expired.", 400, "CHALLENGE_EXPIRED");
  }

  const config = getAuthConfig();
  let verification;
  try {
    verification = await verifyRegistrationResponse({
      response: input.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: false,
    });
  } catch (error) {
    // Surface the underlying SimpleWebAuthn error in server logs (origin/RP ID mismatches, etc.).
    console.error("WebAuthn registration verification failed", {
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      error,
    });
    throw new AuthError("WebAuthn registration could not be verified.", 400, "WEBAUTHN_FAILED");
  }

  if (!verification.verified || !verification.registrationInfo) {
    throw new AuthError("WebAuthn registration could not be verified.", 400, "WEBAUTHN_FAILED");
  }

  const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
  const verified: VerifiedRegistrationCredential = {
    id: credential.id,
    publicKey: credential.publicKey,
    counter: credential.counter,
    transports: credential.transports,
    deviceType: credentialDeviceType,
    backedUp: credentialBackedUp,
  };

  const result = await completeRegistration({
    rawToken: input.rawToken,
    credential: verified,
  });

  return { sessionToken: result.sessionToken };
}

export async function beginAuthentication(): Promise<{
  challengeId: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}> {
  const config = getAuthConfig();
  const options = await generateAuthenticationOptions({
    rpID: config.rpID,
    userVerification: "preferred",
    allowCredentials: [],
  });

  const challengeId = randomToken(24);
  await store.insertChallenge({
    id: challengeId,
    challenge: options.challenge,
    type: "authentication",
    expiresAt: addMinutesIso(config.challengeTtlMinutes),
    createdAt: nowIso(),
  });

  return { challengeId, options };
}

export async function finishAuthentication(input: {
  challengeId: string | undefined;
  response: AuthenticationResponseJSON;
}): Promise<{ sessionToken: string }> {
  if (!input.challengeId) {
    throw new AuthError("Authentication challenge is missing.", 400, "CHALLENGE_MISSING");
  }

  const challenge = await store.getChallengeById(input.challengeId);
  await store.deleteChallenge(input.challengeId);

  if (!challenge || challenge.type !== "authentication") {
    throw new AuthError("Authentication challenge is invalid.", 400, "CHALLENGE_INVALID");
  }
  if (Date.parse(challenge.expiresAt) <= Date.now()) {
    throw new AuthError("Authentication challenge has expired.", 400, "CHALLENGE_EXPIRED");
  }

  const credentialId =
    typeof input.response?.id === "string" ? input.response.id : "";
  if (!credentialId) {
    throw new AuthError("Unknown or revoked authenticator.", 401, "AUTH_FAILED");
  }

  const { credential } = await getActiveCredentialForAuthentication(credentialId);

  const config = getAuthConfig();
  let verification;
  try {
    verification = await verifyAuthenticationResponse({
      response: input.response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      requireUserVerification: false,
      credential: {
        id: credential.id,
        publicKey: toArrayBufferBytes(credential.publicKey),
        counter: credential.counter,
        transports: credential.transports as AuthenticatorTransport[] | undefined,
      },
    });
  } catch (error) {
    console.error("WebAuthn authentication verification failed", {
      expectedOrigin: config.origin,
      expectedRPID: config.rpID,
      error,
    });
    throw new AuthError("WebAuthn authentication could not be verified.", 401, "WEBAUTHN_FAILED");
  }

  if (!verification.verified || !verification.authenticationInfo) {
    throw new AuthError("WebAuthn authentication could not be verified.", 401, "WEBAUTHN_FAILED");
  }

  const result = await completeAuthentication({
    credentialId: credential.id,
    newCounter: verification.authenticationInfo.newCounter,
  });

  return { sessionToken: result.sessionToken };
}
