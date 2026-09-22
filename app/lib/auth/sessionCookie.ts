/**
 * Signed session cookies for Edge-friendly auth checks.
 *
 * Cookie format: `<base64url(JSON payload)>.<base64url(HMAC-SHA256)>`
 *
 * Why signed cookies?
 * - `proxy.ts` runs on the Edge and must not open Turso/SQLite on every request.
 * - The proxy verifies the HMAC + expiry only (fast path).
 * - API routes call `getSession()` which also checks the database so revoked
 *   users/sessions are rejected for sensitive actions.
 *
 * Keep SESSION_SECRET private. Rotating it invalidates all existing cookies.
 */
import { getAuthConfig } from "./config";
import type { AuthSession, SessionRole } from "./types";

export type SignedSessionPayload = {
  /** Cookie schema version — bump if the payload shape changes. */
  v: 1;
  /** Opaque session token; hashed server-side for DB lookups. */
  tok: string;
  id: string;
  role: SessionRole;
  userId: string | null;
  companyId: string | null;
  userName: string | null;
  companyName: string | null;
  /** ISO-8601 expiry timestamp. */
  exp: string;
};

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/");
  const padLength = (4 - (padded.length % 4)) % 4;
  const base64 = padded + "=".repeat(padLength);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

async function signPayload(encodedPayload: string, secret: string): Promise<string> {
  const key = await importHmacKey(secret);
  const signature = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(encodedPayload),
  );
  return bytesToBase64Url(new Uint8Array(signature));
}

async function verifySignature(
  encodedPayload: string,
  signature: string,
  secret: string,
): Promise<boolean> {
  const key = await importHmacKey(secret);
  // Copy into a fresh ArrayBuffer so TypeScript/DOM BufferSource typing is satisfied.
  const signatureBytes = base64UrlToBytes(signature);
  const signatureBuffer = new Uint8Array(signatureBytes).buffer;
  return crypto.subtle.verify(
    "HMAC",
    key,
    signatureBuffer,
    new TextEncoder().encode(encodedPayload),
  );
}

/** Split `payload.signature` on the last dot so payloads never confuse the parser. */
function splitSignedValue(value: string): { encodedPayload: string; signature: string } | null {
  const separator = value.lastIndexOf(".");
  if (separator <= 0 || separator === value.length - 1) return null;
  return {
    encodedPayload: value.slice(0, separator),
    signature: value.slice(separator + 1),
  };
}

export async function signSessionCookie(payload: SignedSessionPayload): Promise<string> {
  const secret = getAuthConfig().sessionSecret;
  if (!secret) {
    throw new Error("SESSION_SECRET must be set in production.");
  }
  const encodedPayload = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  const signature = await signPayload(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

export async function verifySessionCookie(
  value: string | undefined | null,
): Promise<SignedSessionPayload | null> {
  if (!value) return null;

  const parts = splitSignedValue(value);
  if (!parts) return null;

  const secret = getAuthConfig().sessionSecret;
  if (!secret) return null;

  const valid = await verifySignature(parts.encodedPayload, parts.signature, secret);
  if (!valid) return null;

  try {
    const json = new TextDecoder().decode(base64UrlToBytes(parts.encodedPayload));
    const parsed = JSON.parse(json) as SignedSessionPayload;

    if (parsed.v !== 1 || typeof parsed.tok !== "string" || typeof parsed.id !== "string") {
      return null;
    }
    if (parsed.role !== "user" && parsed.role !== "admin") return null;
    if (typeof parsed.exp !== "string" || Date.parse(parsed.exp) <= Date.now()) {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

export function payloadToAuthSession(payload: SignedSessionPayload): AuthSession {
  return {
    id: payload.id,
    role: payload.role,
    userId: payload.userId,
    companyId: payload.companyId,
    userName: payload.userName,
    companyName: payload.companyName,
    expiresAt: payload.exp,
  };
}
