/**
 * Request proxy (Next.js middleware-style gate).
 *
 * Trust model:
 * - Public routes pass through without a session.
 * - Protected routes require a valid *signed* session cookie (HMAC + expiry).
 * - This layer does **not** query Turso. That keeps Edge fast and avoids native DB deps.
 * - Revocation is enforced on API routes via `getSession()` (DB-backed).
 *   Client pages also re-check `/api/session` through `useRequireSession`.
 */
import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "./app/lib/auth/config";
import { payloadToAuthSession, verifySessionCookie } from "./app/lib/auth/sessionCookie";

const PUBLIC_EXACT = new Set([
  "/",
  "/login",
  "/admin/login",
  "/api/session",
  "/api/logout",
  "/api/auth",
  "/api/login",
  "/api/admin/login",
]);

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  if (pathname.startsWith("/register/")) return true;
  if (pathname.startsWith("/api/register/")) return true;
  return false;
}

function isAdminPath(pathname: string): boolean {
  if (pathname === "/admin/login" || pathname === "/api/admin/login") return false;
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname.startsWith("/api/admin/")
  );
}

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (isPublicPath(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const payload = await verifySessionCookie(token);
  const session = payload ? payloadToAuthSession(payload) : null;

  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { ok: false, message: "Authentication required." },
        { status: 401 },
      );
    }
    const login = request.nextUrl.clone();
    login.pathname = isAdminPath(pathname) ? "/admin/login" : "/login";
    login.search = "";
    return NextResponse.redirect(login);
  }

  if (isAdminPath(pathname) && session.role !== "admin") {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ ok: false, message: "Not authorized." }, { status: 403 });
    }
    const login = request.nextUrl.clone();
    login.pathname = "/admin/login";
    login.search = "";
    return NextResponse.redirect(login);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|assets/|fonts/|company-documents/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|pdf)$).*)",
  ],
};
