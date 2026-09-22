"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { BrandMark } from "../components/Brand";
import { AuthChecking, useRequireSession } from "../lib/auth/useRequireSession";

type CompanySummary = {
  id: string;
  name: string;
  seatLimit: number;
  status: "active" | "disabled";
  allocatedSeats: number;
  registeredSeats: number;
};

type UserSummary = {
  id: string;
  name: string;
  status: "pending" | "active" | "revoked";
  hasActiveCredential: boolean;
  lastUsedAt: string | null;
  pendingInvitationExpiresAt: string | null;
};

function statusLabel(status: string) {
  if (status === "active") return "Active";
  if (status === "pending") return "Pending";
  if (status === "revoked") return "Revoked";
  if (status === "disabled") return "Disabled";
  return status;
}

/**
 * Admin console for a single-tenant deployment.
 * One company per app instance — clone the project for another customer.
 */
export default function AdminPage() {
  const { session, checking, logout } = useRequireSession({ role: "admin" });
  const [company, setCompany] = useState<CompanySummary | null>(null);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [companyNameInput, setCompanyNameInput] = useState("");
  const [seatLimitInput, setSeatLimitInput] = useState("");
  const [newUserName, setNewUserName] = useState("");
  const [busy, setBusy] = useState(false);
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  const loadTenant = useCallback(async () => {
    const res = await fetch("/api/admin/tenant", { cache: "no-store" });
    const data: unknown = await res.json().catch(() => null);
    const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
    if (!res.ok) {
      setError(typeof obj?.message === "string" ? obj.message : "Failed to load company.");
      return;
    }
    const nextCompany = obj?.company as CompanySummary;
    const nextUsers = Array.isArray(obj?.users) ? (obj.users as UserSummary[]) : [];
    setCompany(nextCompany);
    setUsers(nextUsers);
    setCompanyNameInput(nextCompany.name);
    setSeatLimitInput(String(nextCompany.seatLimit));
  }, []);

  useEffect(() => {
    if (checking || !session) return;
    void loadTenant();
  }, [checking, loadTenant, session]);

  async function api(url: string, init?: RequestInit) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(url, {
        ...init,
        headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
      });
      const data: unknown = await res.json().catch(() => null);
      const obj = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
      if (!res.ok) {
        throw new Error(typeof obj?.message === "string" ? obj.message : "Request failed.");
      }
      return obj;
    } finally {
      setBusy(false);
    }
  }

  async function saveTenantSettings(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/admin/tenant", {
        method: "PATCH",
        body: JSON.stringify({
          name: companyNameInput,
          seatLimit: Number.parseInt(seatLimitInput, 10),
        }),
      });
      await loadTenant();
      setNotice("Company settings updated.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  async function addUser(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api("/api/admin/users", {
        method: "POST",
        body: JSON.stringify({ name: newUserName }),
      });
      setNewUserName("");
      await loadTenant();
      setNotice("Seat created.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  async function invite(userId: string) {
    try {
      const obj = await api(`/api/admin/users/${userId}/invite`, { method: "POST" });
      const url = typeof obj?.invitationUrl === "string" ? obj.invitationUrl : null;
      setLastInviteUrl(url);
      await loadTenant();
      setNotice("Invitation created. Copy the URL now; the raw token is not stored.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  async function replaceDevice(userId: string) {
    try {
      const obj = await api(`/api/admin/users/${userId}/replace`, { method: "POST" });
      const url = typeof obj?.invitationUrl === "string" ? obj.invitationUrl : null;
      setLastInviteUrl(url);
      await loadTenant();
      setNotice("Old credential revoked. Copy the new invitation URL now.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  async function revokeUser(userId: string) {
    try {
      await api(`/api/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "revoked" }),
      });
      await loadTenant();
      setNotice("User revoked.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  async function restoreUser(userId: string) {
    try {
      await api(`/api/admin/users/${userId}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "pending" }),
      });
      await loadTenant();
      setNotice("User restored. Generate an invitation to register their device.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  async function revokeCredential(userId: string) {
    try {
      await api(`/api/admin/users/${userId}/revoke-credential`, { method: "POST" });
      await loadTenant();
      setNotice("Credential revoked.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    }
  }

  if (checking || !session) return <AuthChecking />;

  return (
    <div className="sg-page">
      <div className="sg-shell sg-shell-lg">
        <div className="sg-panel">
          <div className="flex flex-col gap-5 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <BrandMark href="/submittal-go" />
              <h1 className="sg-title mt-5">Admin</h1>
              <p className="sg-subtitle">
                Manage seats and invitations for this company deployment.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <Link href="/submittal-go" className="sg-btn sg-btn-secondary h-10">
                Submittal Go
              </Link>
              <button type="button" onClick={logout} className="sg-btn sg-btn-primary h-10">
                Log out
              </button>
            </div>
          </div>

          {error ? <div className="mt-6 sg-alert sg-alert-error">{error}</div> : null}
          {notice ? <div className="mt-6 sg-alert sg-alert-info">{notice}</div> : null}
          {lastInviteUrl ? (
            <div className="mt-4 sg-list-item">
              <div className="text-sm font-semibold">Registration invitation</div>
              <div className="mt-2 break-all text-xs text-[var(--sg-muted)]">{lastInviteUrl}</div>
              <button
                type="button"
                onClick={() => navigator.clipboard.writeText(lastInviteUrl)}
                className="sg-btn sg-btn-secondary mt-3 h-9 text-xs"
              >
                Copy URL
              </button>
            </div>
          ) : null}

          {company ? (
            <>
              <form
                onSubmit={saveTenantSettings}
                className="mt-8 grid gap-3 sm:grid-cols-[1fr_120px_auto]"
              >
                <input
                  value={companyNameInput}
                  onChange={(e) => setCompanyNameInput(e.target.value)}
                  placeholder="Company name"
                  className="sg-input"
                  aria-label="Company name"
                />
                <input
                  value={seatLimitInput}
                  onChange={(e) => setSeatLimitInput(e.target.value)}
                  type="number"
                  min={company.allocatedSeats}
                  placeholder="Seats"
                  className="sg-input"
                  aria-label="Seat limit"
                />
                <button type="submit" disabled={busy} className="sg-btn sg-btn-primary">
                  Save settings
                </button>
              </form>

              <p className="mt-3 text-sm text-[var(--sg-muted)]">
                License: {company.allocatedSeats} allocated / {company.seatLimit} seats
              </p>

              <div className="sg-divider" />

              <form onSubmit={addUser} className="flex flex-col gap-2 sm:flex-row">
                <input
                  value={newUserName}
                  onChange={(e) => setNewUserName(e.target.value)}
                  placeholder="Employee name"
                  className="sg-input flex-1"
                />
                <button type="submit" disabled={busy} className="sg-btn sg-btn-primary">
                  Add user / seat
                </button>
              </form>

              <div className="mt-6 space-y-3">
                {users.length === 0 ? (
                  <div className="sg-empty">No seats allocated yet.</div>
                ) : (
                  users.map((user) => (
                    <div key={user.id} className="sg-list-item">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <div className="text-sm font-semibold">{user.name}</div>
                          <div className="mt-1 text-xs text-[var(--sg-muted)]">
                            {statusLabel(user.status)}
                            {user.hasActiveCredential ? " · Device registered" : " · No device"}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {user.status === "revoked" ? (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => restoreUser(user.id)}
                              className="sg-btn sg-btn-secondary h-9 text-xs"
                            >
                              Restore user
                            </button>
                          ) : (
                            <>
                              {!user.hasActiveCredential ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => invite(user.id)}
                                  className="sg-btn sg-btn-secondary h-9 text-xs"
                                >
                                  Generate invitation
                                </button>
                              ) : null}
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => replaceDevice(user.id)}
                                className="sg-btn sg-btn-secondary h-9 text-xs"
                              >
                                Replace device
                              </button>
                              <button
                                type="button"
                                disabled={busy || !user.hasActiveCredential}
                                onClick={() => revokeCredential(user.id)}
                                className="sg-btn sg-btn-secondary h-9 text-xs"
                              >
                                Revoke credential
                              </button>
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => revokeUser(user.id)}
                                className="sg-btn sg-btn-secondary h-9 text-xs"
                              >
                                Revoke user
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          ) : (
            <div className="mt-8 sg-empty sg-checking">Loading company…</div>
          )}
        </div>
      </div>
    </div>
  );
}
