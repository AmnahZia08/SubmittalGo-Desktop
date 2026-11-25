import { describe, expect, it, vi } from "vitest";
import {
  ATTACHMENTS_STORAGE_KEY,
  CUSTOM_INDEX_STORAGE_KEY,
  PROJECT_DETAILS_STORAGE_KEY,
  newDetailRow,
  parseAttachments,
  parseCustomIndexMeta,
  parseProjectDetails,
} from "@/app/lib/submittalPersistence";

describe("storage keys", () => {
  it("keeps stable localStorage key names", () => {
    expect(ATTACHMENTS_STORAGE_KEY).toBe("sm_attachments_v1");
    expect(PROJECT_DETAILS_STORAGE_KEY).toBe("sm_project_details_v1");
    expect(CUSTOM_INDEX_STORAGE_KEY).toBe("sm_custom_index_v1");
  });
});

describe("newDetailRow", () => {
  it("creates an empty labeled row with a fresh id", () => {
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => "detail-1",
    });
    expect(newDetailRow()).toEqual({ id: "detail-1", label: "", value: "" });
  });
});

describe("parseAttachments", () => {
  it("returns [] for null, invalid JSON, or non-arrays", () => {
    expect(parseAttachments(null)).toEqual([]);
    expect(parseAttachments("{")).toEqual([]);
    expect(parseAttachments("{}")).toEqual([]);
    expect(parseAttachments('"x"')).toEqual([]);
  });

  it("skips non-object rows and fills defaults", () => {
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => "gen-id",
    });
    const rows = parseAttachments(
      JSON.stringify([
        null,
        "bad",
        {
          name: "Datasheet",
          status: "na",
          hideHeading: true,
          remarks: "see notes",
          storedFileName: "a.pdf",
          storedFileType: "application/pdf",
          storedFileSize: 12,
          storedFileLastModified: 99,
        },
        { id: "keep", status: "attached" },
        { id: "  ", name: "blank-id" },
      ]),
    );

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({
      id: "gen-id",
      name: "Datasheet",
      status: "na",
      hideHeading: true,
      remarks: "see notes",
      storedFileName: "a.pdf",
      storedFileSize: 12,
    });
    expect(rows[1]).toMatchObject({ id: "keep", status: "attached", hideHeading: false });
    expect(rows[2]!.id).toBe("gen-id");
  });

  it("treats unknown status as attached", () => {
    const rows = parseAttachments(JSON.stringify([{ id: "1", status: "weird" }]));
    expect(rows[0]!.status).toBe("attached");
  });
});

describe("parseProjectDetails", () => {
  it("returns one empty row for null / invalid payloads", () => {
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => "fallback",
    });
    expect(parseProjectDetails(null)).toEqual([
      { id: "fallback", label: "", value: "" },
    ]);
    expect(parseProjectDetails("[]")).toEqual([
      { id: "fallback", label: "", value: "" },
    ]);
    expect(parseProjectDetails("{")).toEqual([
      { id: "fallback", label: "", value: "" },
    ]);
  });

  it("parses valid rows and coerces non-string label/value to empty", () => {
    const rows = parseProjectDetails(
      JSON.stringify([
        { id: "p1", label: "Project", value: "Tower A" },
        null,
        { label: 1, value: 2 },
        { id: "p2", label: "Client", value: "Acme" },
      ]),
    );
    expect(rows).toEqual([
      { id: "p1", label: "Project", value: "Tower A" },
      { id: expect.any(String), label: "", value: "" },
      { id: "p2", label: "Client", value: "Acme" },
    ]);
  });
});

describe("parseCustomIndexMeta", () => {
  it("returns null for missing or invalid meta", () => {
    expect(parseCustomIndexMeta(null)).toBeNull();
    expect(parseCustomIndexMeta("{")).toBeNull();
    expect(parseCustomIndexMeta(JSON.stringify({ name: "x" }))).toBeNull();
    expect(parseCustomIndexMeta(JSON.stringify({ size: 1 }))).toBeNull();
  });

  it("parses name/size and defaults lastModified", () => {
    expect(
      parseCustomIndexMeta(JSON.stringify({ name: "index.pdf", size: 42 })),
    ).toEqual({ name: "index.pdf", size: 42, lastModified: 0 });
    expect(
      parseCustomIndexMeta(
        JSON.stringify({ name: "index.pdf", size: 42, lastModified: 9 }),
      ),
    ).toEqual({ name: "index.pdf", size: 42, lastModified: 9 });
  });
});
