import { afterEach, describe, expect, it, vi } from "vitest";
import { confirmDialog } from "@/app/lib/desktop/bridge";
import { installDesktopMock } from "../helpers/desktopMock";

describe("confirmDialog", () => {
  afterEach(() => {
    delete window.submittalDesktop;
  });

  it("uses the native desktop dialog (app icon) when available", async () => {
    const mock = installDesktopMock();
    const confirm = vi.fn(async () => ({ ok: true, confirmed: true }));
    mock.api.confirm = confirm;
    const browserConfirm = vi.spyOn(window, "confirm");
    expect(await confirmDialog({ message: "Start a new submittal?" })).toBe(true);
    expect(confirm).toHaveBeenCalledWith({ message: "Start a new submittal?" });
    expect(browserConfirm).not.toHaveBeenCalled();
  });

  it("falls back to window.confirm outside the desktop app", async () => {
    const browserConfirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    expect(await confirmDialog({ message: "Sure?", detail: "Details" })).toBe(false);
    expect(browserConfirm).toHaveBeenCalledWith("Sure?\n\nDetails");
  });
});
