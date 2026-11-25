import { describe, expect, it } from "vitest";
import { useRequireSession } from "@/app/lib/auth/useRequireSession";

describe("useRequireSession desktop stub", () => {
  it("always returns a local desktop session without checking auth", async () => {
    const { session, checking, logout } = useRequireSession({ role: "admin" });
    expect(checking).toBe(false);
    expect(session).toEqual({
      role: "user",
      userName: "Desktop",
      companyName: null,
    });
    await expect(logout()).resolves.toBeUndefined();
  });
});
