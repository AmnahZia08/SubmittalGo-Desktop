import fs from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "pdf-lib";
import { generateSubmittalPdf } from "@/app/lib/pdf/generateSubmittalPdf";
import { putFile } from "@/app/lib/fileStore";
import { makePdfFile } from "../helpers/pdfFixtures";

const fontPath = path.resolve(__dirname, "../../public/fonts/NotoSans-Regular.ttf");
const logoPath = path.resolve(__dirname, "../../public/assets/logo.jpg");

function mockAssetFetch() {
  const fontBytes = fs.readFileSync(fontPath);
  const logoBytes = fs.existsSync(logoPath) ? fs.readFileSync(logoPath) : null;

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/fonts/NotoSans-Regular.ttf")) {
        return new Response(fontBytes, { status: 200 });
      }
      if (url.includes("/assets/logo.jpg") && logoBytes) {
        return new Response(logoBytes, {
          status: 200,
          headers: { "Content-Type": "image/jpeg" },
        });
      }
      return new Response(null, { status: 404 });
    }),
  );
}

describe("generateSubmittalPdf (functional)", () => {
  beforeAll(() => {
    expect(fs.existsSync(fontPath)).toBe(true);
  });

  it("builds cover + generated index + attachment headings + NA placeholder", async () => {
    mockAssetFetch();

    const bytes = await generateSubmittalPdf({
      projectDetails: [
        { label: "Project", value: "Tower A" },
        { label: "Client", value: "Acme" },
      ],
      attachments: [
        { id: "att-na", name: "Fire Cert", status: "na", remarks: "pending" },
        { id: "att-empty", name: "Missing file", status: "attached", hideHeading: false },
      ],
    });

    const doc = await PDFDocument.load(bytes);
    // cover + index + Fire Cert heading + NA page + Missing file heading = 5
    // (Missing file has no IDB content, so no extra pages)
    expect(doc.getPageCount()).toBe(5);
  });

  it("omits generated index and inserts custom index PDF pages instead", async () => {
    mockAssetFetch();
    const customIndex = await makePdfFile(2, "custom-index.pdf");

    const bytes = await generateSubmittalPdf({
      projectDetails: [{ label: "Job", value: "1" }],
      attachments: [],
      customIndexFile: customIndex,
    });

    const doc = await PDFDocument.load(bytes);
    // cover (1) + custom index (2) = 3
    expect(doc.getPageCount()).toBe(3);
  });

  it("merges attached PDF pages after each heading", async () => {
    mockAssetFetch();
    const attachment = await makePdfFile(2, "datasheet.pdf");
    await putFile("att-pdf", attachment);

    const bytes = await generateSubmittalPdf({
      projectDetails: [],
      attachments: [
        {
          id: "att-pdf",
          name: "Datasheet",
          status: "attached",
          hideHeading: false,
        },
      ],
    });

    const doc = await PDFDocument.load(bytes);
    // cover + index + heading + 2 attachment pages = 5
    expect(doc.getPageCount()).toBe(5);
  });

  it("skips heading pages when hideHeading is true", async () => {
    mockAssetFetch();
    const attachment = await makePdfFile(1, "raw.pdf");
    await putFile("att-raw", attachment);

    const bytes = await generateSubmittalPdf({
      projectDetails: [{ label: "A", value: "B" }],
      attachments: [
        {
          id: "att-raw",
          name: "Raw PDF",
          status: "attached",
          hideHeading: true,
        },
      ],
    });

    const doc = await PDFDocument.load(bytes);
    // cover + index + 1 attachment page (no heading) = 3
    expect(doc.getPageCount()).toBe(3);
  });

  it("stamps page numbers using the final page total", async () => {
    mockAssetFetch();
    const bytes = await generateSubmittalPdf({
      projectDetails: [{ label: "X", value: "Y" }],
      attachments: [],
    });
    // cover + index = 2; footer text is drawn — smoke-check byte length & load
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBe(2);
    expect(bytes.byteLength).toBeGreaterThan(500);
  });
});
