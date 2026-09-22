"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import type { PublicKeyCredentialCreationOptionsJSON } from "@simplewebauthn/browser";
import { BrandMark } from "../../components/Brand";

export default function RegisterPage() {
  const params = useParams<{ token: string }>();
  const router = useRouter();
  const token = typeof params.token === "string" ? params.token : "";

  const [status, setStatus] = useState<"loading" | "ready" | "invalid">("loading");
  const [userName, setUserName] = useState("");
  const [companyName, setCompanyName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  useEffect(() => {
    if (!token) {
      setStatus("invalid");
      setError("Invitation is invalid.");
      return;
    }

    let cancelled = false;
    (async () => {
      const res = await fetch(`/api/register/${encodeURIComponent(token)}?preview=1`);
      const data: unknown = await res.json().catch(() => null);
      const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      if (cancelled) return;
      if (!res.ok || obj?.ok !== true) {
        setStatus("invalid");
        setError(typeof obj?.message === "string" ? obj.message : "Invitation is invalid.");
        return;
      }
      setUserName(typeof obj.userName === "string" ? obj.userName : "");
      setCompanyName(typeof obj.companyName === "string" ? obj.companyName : "");
      setStatus("ready");
    })();

    return () => {
      cancelled = true;
    };
  }, [token]);

  async function onRegister() {
    setError(null);
    setIsSubmitting(true);
    try {
      const optionsRes = await fetch(`/api/register/${encodeURIComponent(token)}`);
      const optionsData: unknown = await optionsRes.json().catch(() => null);
      const optionsObj =
        optionsData && typeof optionsData === "object"
          ? (optionsData as Record<string, unknown>)
          : null;
      if (!optionsRes.ok) {
        setError(
          typeof optionsObj?.message === "string"
            ? optionsObj.message
            : "Could not start device registration.",
        );
        return;
      }

      const options = optionsObj?.options as PublicKeyCredentialCreationOptionsJSON | undefined;
      if (!options) {
        setError("Unexpected response.");
        return;
      }

      const credential = await startRegistration({ optionsJSON: options });
      const verifyRes = await fetch(`/api/register/${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(credential),
      });
      const verifyData: unknown = await verifyRes.json().catch(() => null);
      const verifyObj =
        verifyData && typeof verifyData === "object"
          ? (verifyData as Record<string, unknown>)
          : null;
      if (!verifyRes.ok || verifyObj?.ok !== true) {
        setError(
          typeof verifyObj?.message === "string"
            ? verifyObj.message
            : "Device registration failed.",
        );
        return;
      }

      router.push("/submittal-go");
      router.refresh();
    } catch (err) {
      const name = err && typeof err === "object" && "name" in err ? String(err.name) : "";
      if (name === "NotAllowedError") {
        setError("Registration was cancelled.");
      } else {
        setError("Device registration failed.");
      }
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
          <p className="sg-chip">Device setup</p>
          <h1 className="sg-title mt-4">Register this device</h1>
          {status === "loading" ? (
            <p className="sg-subtitle sg-checking">Checking invitation…</p>
          ) : status === "invalid" ? (
            <div className="mt-4 sg-alert sg-alert-error">{error ?? "Invitation is invalid."}</div>
          ) : (
            <>
              <p className="sg-subtitle">
                <span className="font-semibold text-[var(--sg-ink)]">{userName}</span> at{" "}
                <span className="font-semibold text-[var(--sg-ink)]">{companyName}</span> can
                register Face ID, Touch ID, Windows Hello, or a compatible security key on this
                device.
              </p>
              {error ? <div className="mt-4 sg-alert sg-alert-error">{error}</div> : null}
              <button
                type="button"
                disabled={isSubmitting}
                onClick={onRegister}
                className="sg-btn sg-btn-primary mt-8 w-full"
              >
                {isSubmitting ? "Waiting for authenticator…" : "Register this device"}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
