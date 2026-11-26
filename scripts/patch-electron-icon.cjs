/**
 * Unpackaged `electron .` on macOS uses Electron.app's bundled electron.icns
 * for the Dock. Copy our app icon over it after install so the dock matches.
 */
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");

const root = path.join(__dirname, "..");
const srcIcns = path.join(root, "electron", "assets", "icon.icns");
const electronApp = path.join(
  root,
  "node_modules",
  "electron",
  "dist",
  "Electron.app",
);
const destIcns = path.join(electronApp, "Contents", "Resources", "electron.icns");
const infoPlist = path.join(electronApp, "Contents", "Info.plist");

if (process.platform !== "darwin") {
  process.exit(0);
}

if (!fs.existsSync(srcIcns)) {
  console.warn("[patch-electron-icon] Missing electron/assets/icon.icns — skip.");
  process.exit(0);
}

if (!fs.existsSync(destIcns)) {
  console.warn("[patch-electron-icon] Electron.app not installed — skip.");
  process.exit(0);
}

fs.copyFileSync(srcIcns, destIcns);
console.log("[patch-electron-icon] Replaced Electron.app dock icon.");

if (fs.existsSync(infoPlist)) {
  try {
    execFileSync("plutil", ["-replace", "CFBundleName", "-string", "Submittal Go", infoPlist]);
    execFileSync("plutil", [
      "-replace",
      "CFBundleDisplayName",
      "-string",
      "Submittal Go",
      infoPlist,
    ]);
    console.log("[patch-electron-icon] Updated Electron.app display name.");
  } catch (err) {
    console.warn(
      "[patch-electron-icon] Could not update Info.plist:",
      err instanceof Error ? err.message : err,
    );
  }
}
