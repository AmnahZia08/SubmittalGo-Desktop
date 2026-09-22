"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { startAuthentication } from "@simplewebauthn/browser";
import type { PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/browser";
import { BrandMark } from "../components/Brand";
import { messageFromPayload, readJsonRecord } from "../lib/auth/apiJson";

export default function LoginPage() {
  const router = useRouter();
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [testLoginEnabled, setTestLoginEnabled] = useState(false);
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch("/api/login", { cache: "no-store" });
        const obj = await readJsonRecord(res);
        if (!cancelled && res.ok && obj?.testLoginEnabled === true) {
          setTestLoginEnabled(true);
        }
      } catch {
        // Passkey-only when the probe fails.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const canSubmitPasskey = useMemo(() => !isSubmitting, [isSubmitting]);
  const canSubmitPassword = useMemo(
    () => !isSubmitting && identifier.trim().length > 0 && password.length > 0,
    [identifier, isSubmitting, password],
  );

  async function onPasskeySubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const optionsRes = await fetch("/api/auth", { method: "GET", cache: "no-store" });
      const optionsObj = await readJsonRecord(optionsRes);

      if (!optionsRes.ok) {
        setError(messageFromPayload(optionsObj, "Could not start passkey sign-in."));
        return;
      }

      const options = optionsObj?.options as PublicKeyCredentialRequestOptionsJSON | undefined;
      if (!options) {
        setError("Unexpected response.");
        return;
      }

      const assertion = await startAuthentication({ optionsJSON: options });
      const verifyRes = await fetch("/api/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(assertion),
      });
      const verifyObj = await readJsonRecord(verifyRes);

      if (!verifyRes.ok) {
        setError(messageFromPayload(verifyObj, "Passkey sign-in failed."));
        return;
      }

      router.push("/submittal-go");
      router.refresh();
    } catch (err) {
      const name = err && typeof err === "object" && "name" in err ? String(err.name) : "";
      if (name === "NotAllowedError") {
        setError("Sign-in was cancelled or no passkey is available on this device.");
      } else {
        setError("Passkey sign-in failed.");
      }
    } finally {
      setIsSubmitting(false);
    }
  }

  async function onPasswordSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setIsSubmitting(true);
    try {
      const res = await fetch("/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifier, password }),
      });
      const obj = await readJsonRecord(res);
      if (!res.ok) {
        setError(messageFromPayload(obj, "Sign-in failed."));
        return;
      }
      router.push("/submittal-go");
      router.refresh();
    } catch {
      setError("Sign-in failed.");
    } finally {
      setIsSubmitting(false);
    }
  }

  return (
    <div className="sg-page">
      <div className="sg-shell sg-shell-sm flex flex-1 flex-col justify-center">
        <div className="mb-8 flex justify-center">
          <BrandMark />
        </div>
        <div className="sg-panel">
          <p className="sg-chip">Passkey access</p>
          <h1 className="sg-title mt-4">Welcome back</h1>
          <p className="sg-subtitle">
            Sign in with the passkey registered on this device to open Submittal Go.
          </p>

          <form onSubmit={onPasskeySubmit} className="mt-8 space-y-4">
            {error ? <div className="sg-alert sg-alert-error">{error}</div> : null}

            <button
              type="submit"
              disabled={!canSubmitPasskey}
              className="sg-btn sg-btn-primary w-full"
            >
              {isSubmitting ? "Waiting for authenticator…" : "Sign in with passkey"}
            </button>
          </form>

          {testLoginEnabled ? (
            <div className="mt-8 border-t border-[var(--sg-line)] pt-8">
              <p className="sg-chip">Temporary test access</p>
              <p className="sg-subtitle mt-2">
                Password sign-in for a limited demo window. Submittal access only (not admin).
              </p>
              <form onSubmit={onPasswordSubmit} className="mt-4 space-y-4">
                <div>
                  <label className="sg-label" htmlFor="test-user">
                    Username
                  </label>
                  <input
                    id="test-user"
                    className="sg-input mt-1"
                    autoComplete="username"
                    value={identifier}
                    onChange={(e) => setIdentifier(e.target.value)}
                  />
                </div>
                <div>
                  <label className="sg-label" htmlFor="test-password">
                    Password
                  </label>
                  <input
                    id="test-password"
                    type="password"
                    className="sg-input mt-1"
                    autoComplete="current-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                </div>
                <button
                  type="submit"
                  disabled={!canSubmitPassword}
                  className="sg-btn sg-btn-secondary w-full"
                >
                  {isSubmitting ? "Signing in…" : "Sign in with password"}
                </button>
              </form>
            </div>
          ) : null}

          <p className="mt-8 text-center text-sm text-[var(--sg-muted)]">
            Provider access is separate.{" "}
            <Link
              href="/admin/login"
              className="font-semibold text-[var(--sg-accent)] underline-offset-4 hover:underline"
            >
              Admin sign in
            </Link>
          </p>
        </div>
      </div>
    </div>
  );
}
