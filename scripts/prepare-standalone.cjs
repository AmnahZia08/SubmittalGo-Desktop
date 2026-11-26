/**
 * After `next build` (output: "standalone"), stage a relocatable bundle for Electron.
 *
 * 1. Copy public/ + .next/static into .next/standalone (required by Next).
 * 2. Copy that tree to .next/electron-pack/standalone so electron-builder
 *    extraResources keeps nested node_modules (it drops *top-level* node_modules).
 */
const fs = require("fs");
const path = require("path");

const root = path.join(__dirname, "..");
const standaloneSrc = path.join(root, ".next", "standalone");
const packRoot = path.join(root, ".next", "electron-pack");
const packStandalone = path.join(packRoot, "standalone");

function exists(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch {
    return false;
  }
}

/** Recursive copy; dereferences symlinks so packaged paths stay valid. */
function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isSymbolicLink()) {
      const real = fs.realpathSync(from);
      const stat = fs.statSync(real);
      if (stat.isDirectory()) copyDir(real, to);
      else {
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.copyFileSync(real, to);
      }
      continue;
    }
    if (entry.isDirectory()) copyDir(from, to);
    else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
}

function rimraf(dir) {
  fs.rmSync(dir, { recursive: true, force: true });
}

function main() {
  const serverJs = path.join(standaloneSrc, "server.js");
  if (!exists(serverJs)) {
    console.error(
      "[prepare-standalone] Missing .next/standalone/server.js.\n" +
        'Run `next build` with output: "standalone" first.'
    );
    process.exit(1);
  }

  const publicDir = path.join(root, "public");
  const staticDir = path.join(root, ".next", "static");

  if (exists(publicDir)) {
    copyDir(publicDir, path.join(standaloneSrc, "public"));
  }
  if (!exists(staticDir)) {
    console.error("[prepare-standalone] Missing .next/static — build may have failed.");
    process.exit(1);
  }
  copyDir(staticDir, path.join(standaloneSrc, ".next", "static"));

  // Never ship local env files inside the installer.
  for (const name of [".env", ".env.local", ".env.production", ".env.development"]) {
    const envPath = path.join(standaloneSrc, name);
    if (exists(envPath)) fs.rmSync(envPath, { force: true });
  }

  rimraf(packRoot);
  fs.mkdirSync(packRoot, { recursive: true });
  copyDir(standaloneSrc, packStandalone);

  console.log("[prepare-standalone] Ready:");
  console.log(`  local:    ${standaloneSrc}`);
  console.log(`  packaged: ${packStandalone}`);
}

main();
