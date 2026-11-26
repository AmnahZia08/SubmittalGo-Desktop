/**
 * Build electron/assets/icon.ico from icon.png (needed for Windows installers).
 */
const fs = require("fs");
const path = require("path");

async function main() {
  const root = path.join(__dirname, "..");
  const pngPath = path.join(root, "electron", "assets", "icon.png");
  const icoPath = path.join(root, "electron", "assets", "icon.ico");

  if (!fs.existsSync(pngPath)) {
    console.error("[generate-win-icon] Missing electron/assets/icon.png");
    process.exit(1);
  }

  // Lazy require so `npm install` can finish before png-to-ico is present.
  const pngToIco = require("png-to-ico");
  const buf = await pngToIco(pngPath);
  fs.writeFileSync(icoPath, buf);
  console.log(`[generate-win-icon] Wrote ${icoPath}`);
}

main().catch((err) => {
  console.error("[generate-win-icon]", err);
  process.exit(1);
});
