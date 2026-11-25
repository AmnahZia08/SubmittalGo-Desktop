import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_COMPANY_DOCUMENT_BYTES,
  addCompanyDocuments,
  formatCompanyDocumentLabel,
  isPdfFile,
  isWithinCompanyDocumentSizeLimit,
  listCompanyDocuments,
  loadCompanyDocument,
  loadCompanyDocuments,
  prepareCompanyDocumentFile,
  removeCompanyDocument,
  validateCompanyDocumentFiles,
} from "@/app/lib/companyDocuments";
import { makePdfFile } from "../helpers/pdfFixtures";

describe("formatCompanyDocumentLabel", () => {
  it("strips .pdf and title-cases hyphenated names", () => {
    expect(formatCompanyDocumentLabel("Trade-License.pdf")).toBe("Trade License");
    expect(formatCompanyDocumentLabel("iso-9001-CERT.PDF")).toBe("Iso 9001 CERT");
  });

  it("collapses whitespace and handles bare names", () => {
    expect(formatCompanyDocumentLabel("  simple  name  .pdf")).toBe("Simple Name");
    expect(formatCompanyDocumentLabel("plain")).toBe("Plain");
  });
});

describe("isPdfFile", () => {
  it("accepts application/pdf MIME", () => {
    expect(isPdfFile(new File([], "x.bin", { type: "application/pdf" }))).toBe(true);
  });

  it("accepts .pdf extension when MIME is empty (IndexedDB restore)", () => {
    expect(isPdfFile(new File([], "doc.PDF", { type: "" }))).toBe(true);
  });

  it("rejects non-PDFs", () => {
    expect(isPdfFile(new File([], "photo.jpg", { type: "image/jpeg" }))).toBe(false);
    expect(isPdfFile(new File([], "notes.txt", { type: "" }))).toBe(false);
  });
});

describe("isWithinCompanyDocumentSizeLimit / prepareCompanyDocumentFile", () => {
  it("reports size against the 1 MB soft target", async () => {
    const small = await makePdfFile(1);
    expect(isWithinCompanyDocumentSizeLimit(small)).toBe(true);
    expect(small.size).toBeLessThanOrEqual(MAX_COMPANY_DOCUMENT_BYTES);
  });

  it("returns the same file when already under the limit", async () => {
    const file = await makePdfFile(1);
    expect(await prepareCompanyDocumentFile(file)).toBe(file);
  });
});

describe("validateCompanyDocumentFiles", () => {
  it("throws when nothing is selected", () => {
    expect(() => validateCompanyDocumentFiles([])).toThrow("No files selected.");
  });

  it("throws when every file is rejected", () => {
    const bad = new File(["x"], "a.txt", { type: "text/plain" });
    expect(() => validateCompanyDocumentFiles([bad])).toThrow(/Only PDF files are allowed/);
  });

  it("accepts PDFs and reports skipped non-PDFs", async () => {
    const pdf = await makePdfFile(1, "ok.pdf");
    const bad = new File(["x"], "nope.docx", { type: "" });
    const { accepted, skippedMessage } = validateCompanyDocumentFiles([pdf, bad]);
    expect(accepted).toHaveLength(1);
    expect(skippedMessage).toMatch(/Skipped:.*nope\.docx/);
  });
});

describe("company document IndexedDB library", () => {
  it("adds, lists (sorted by label), loads, and removes documents", async () => {
    let n = 0;
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => `doc-${++n}`,
    });

    const zebra = await makePdfFile(1, "zebra-cert.pdf");
    const alpha = await makePdfFile(1, "alpha-cert.pdf");

    const { added, skippedMessage } = await addCompanyDocuments([zebra, alpha]);
    expect(skippedMessage).toBeNull();
    expect(added).toHaveLength(2);

    const listed = await listCompanyDocuments();
    expect(listed.map((d) => d.label)).toEqual(["Alpha Cert", "Zebra Cert"]);

    const file = await loadCompanyDocument(listed[0]!.id);
    expect(file.name).toBe("alpha-cert.pdf");
    expect(file.type).toBe("application/pdf");

    const many = await loadCompanyDocuments(listed.map((d) => d.id));
    expect(many).toHaveLength(2);

    await removeCompanyDocument(listed[0]!.id);
    expect(await listCompanyDocuments()).toHaveLength(1);
  });

  it("replaces an existing entry with the same filename (case-insensitive)", async () => {
    let n = 0;
    vi.stubGlobal("crypto", {
      ...crypto,
      randomUUID: () => `replace-${++n}`,
    });

    const first = await makePdfFile(1, "License.pdf", { label: "v1" });
    const second = await makePdfFile(2, "license.PDF", { label: "v2" });

    const a = await addCompanyDocuments([first]);
    const b = await addCompanyDocuments([second]);
    expect(a.added[0]!.id).toBe(b.added[0]!.id);

    const listed = await listCompanyDocuments();
    expect(listed).toHaveLength(1);
    expect(listed[0]!.fileName).toBe("license.PDF");

    const loaded = await loadCompanyDocument(listed[0]!.id);
    expect(loaded.size).toBe(second.size);
  });

  it("throws when loading a missing id", async () => {
    await expect(loadCompanyDocument("missing")).rejects.toThrow(
      "Company document not found.",
    );
  });
});
