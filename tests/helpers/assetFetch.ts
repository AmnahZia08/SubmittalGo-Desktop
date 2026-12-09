import fs from "node:fs";
import path from "node:path";
import { vi } from "vitest";

const fontPath = path.resolve(__dirname, "../../public/fonts/NotoSans-Regular.ttf");
const logoPath = path.resolve(__dirname, "../../public/assets/logo.jpg");

/** Serve the bundled font/logo to generateSubmittalPdf under jsdom. */
export function mockAssetFetch() {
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
