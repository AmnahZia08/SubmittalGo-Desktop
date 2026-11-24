/**
 * Desktop stub: no login. Pages that still call useRequireSession stay open locally.
 */
"use client";

export type ClientSession = {
  role: "user" | "admin";
  userName: string | null;
  companyName: string | null;
};

const DESKTOP_SESSION: ClientSession = {
  role: "user",
  userName: "Desktop",
  companyName: null,
};

export function useRequireSession(_options?: {
  role?: "admin" | "any";
  loginPath?: string;
}) {
  async function logout() {
    // No-op on desktop (auth removed).
  }

  return { session: DESKTOP_SESSION, checking: false, logout };
}

export function AuthChecking() {
  return (
    <div className="sg-page">
      <div className="sg-shell flex flex-1 items-center justify-center">
        <div className="sg-checking text-sm text-[var(--sg-muted)]">Loading…</div>
      </div>
    </div>
  );
}
