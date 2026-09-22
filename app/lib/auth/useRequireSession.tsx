/**
 * Client hook that requires an authenticated browser session.
 * Pages stay client-rendered; this re-validates against `/api/session` (DB-backed).
 */
"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";

export type ClientSession = {
  role: "user" | "admin";
  userName: string | null;
  companyName: string | null;
};

export function useRequireSession(options?: {
  role?: "admin" | "any";
  loginPath?: string;
}) {
  const router = useRouter();
  const required = options?.role ?? "any";
  const loginPath = options?.loginPath ?? (required === "admin" ? "/admin/login" : "/login");
  const [session, setSession] = useState<ClientSession | null>(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = await fetch("/api/session", { cache: "no-store" });
      const data: unknown = await res.json().catch(() => null);
      const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      if (cancelled) return;

      if (!res.ok || obj?.ok !== true || (obj.role !== "user" && obj.role !== "admin")) {
        router.replace(loginPath);
        return;
      }
      if (required === "admin" && obj.role !== "admin") {
        router.replace(loginPath);
        return;
      }

      setSession({
        role: obj.role,
        userName: typeof obj.userName === "string" ? obj.userName : null,
        companyName: typeof obj.companyName === "string" ? obj.companyName : null,
      });
      setChecking(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [loginPath, required, router]);

  async function logout() {
    await fetch("/api/logout", { method: "POST" });
    router.replace(loginPath);
    router.refresh();
  }

  return { session, checking, logout };
}

export function AuthChecking() {
  return (
    <div className="sg-page">
      <div className="sg-shell flex flex-1 items-center justify-center">
        <div className="sg-checking text-sm text-[var(--sg-muted)]">Checking session…</div>
      </div>
    </div>
  );
}
