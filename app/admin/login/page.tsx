"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { BrandMark } from "../../components/Brand";

export default function AdminLoginPage() {
  const router = useRouter();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = useMemo(() => {
    return identifier.trim().length > 0 && password.length > 0 && !isSubmitting;
  }, [identifier, password, isSubmitting]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/admin/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier: identifier.trim(), password }),
      });
      const data: unknown = await res.json().catch(() => null);
      const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      if (!res.ok || obj?.ok !== true) {
        setError(typeof obj?.message === "string" ? obj.message : "Login failed.");
        return;
      }
      router.push("/admin");
      router.refresh();
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="sg-page">
      <div className="sg-shell sg-shell-sm flex flex-1 flex-col justify-center">
        <div className="mb-8 flex justify-center">
          <BrandMark href="/login" />
        </div>
        <div className="sg-panel">
          <p className="sg-chip">Provider only</p>
          <h1 className="sg-title mt-4">Admin sign in</h1>
          <p className="sg-subtitle">
            This portal is for the software provider. End users must sign in with a passkey.
          </p>

          <form onSubmit={onSubmit} className="mt-8 space-y-4">
            <div>
              <label htmlFor="identifier" className="sg-label">
                Admin username
              </label>
              <input
                id="identifier"
                name="identifier"
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                className="sg-input"
                placeholder="Username"
              />
            </div>

            <div>
              <label htmlFor="password" className="sg-label">
                Admin password
              </label>
              <input
                id="password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="sg-input"
                placeholder="••••••••"
              />
            </div>

            {error ? <div className="sg-alert sg-alert-error">{error}</div> : null}

            <button type="submit" disabled={!canSubmit} className="sg-btn sg-btn-primary w-full">
              {isSubmitting ? "Signing in…" : "Sign in"}
            </button>
          </form>

          <p className="mt-6 text-center text-sm text-[var(--sg-muted)]">
            <Link href="/login" className="font-semibold text-[var(--sg-accent)] underline-offset-4 hover:underline">
              Back to passkey login
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
