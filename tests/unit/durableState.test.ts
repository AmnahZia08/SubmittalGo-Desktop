import { afterEach, describe, expect, it } from "vitest";
import { readState, removeState, writeState } from "@/app/lib/durableState";
import { installDesktopMock } from "../helpers/desktopMock";

describe("durableState", () => {
  afterEach(() => {
    delete window.submittalDesktop;
  });

  it("uses localStorage without the desktop bridge", async () => {
    await writeState("k", "v");
    expect(localStorage.getItem("k")).toBe("v");
    expect(readState("k")).toBe("v");
    await removeState("k");
    expect(readState("k")).toBeNull();
  });

  it("uses userData state on desktop, independent of the page origin", async () => {
    const mock = installDesktopMock();
    await writeState("sm_attachments_v1", "[1]");
    expect(mock.state.get("sm_attachments_v1")).toBe("[1]");
    expect(localStorage.getItem("sm_attachments_v1")).toBeNull();
    localStorage.clear();
    expect(readState("sm_attachments_v1")).toBe("[1]");
  });

  it("migrates a legacy localStorage value once and clears it", async () => {
    localStorage.setItem("sm_project_details_v1", "[legacy]");
    const mock = installDesktopMock();
    expect(readState("sm_project_details_v1")).toBe("[legacy]");
    await new Promise((r) => setTimeout(r, 0));
    expect(mock.state.get("sm_project_details_v1")).toBe("[legacy]");
    expect(localStorage.getItem("sm_project_details_v1")).toBeNull();
  });

  it("does not resurrect a removed key from legacy storage", async () => {
    const mock = installDesktopMock();
    localStorage.setItem("cs_submittal_v1", "{old}");
    mock.state.set("cs_submittal_v1", "{new}");
    await removeState("cs_submittal_v1");
    expect(readState("cs_submittal_v1")).toBeNull();
  });

  it("rejects when the desktop store could not save", async () => {
    const mock = installDesktopMock();
    mock.api.setState = async () => ({ ok: false, message: "disk full" });
    await expect(writeState("k", "v")).rejects.toThrow("disk full");
  });
});
