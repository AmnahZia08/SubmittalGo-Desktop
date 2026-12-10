# Submittal Go Desktop (Electron)

Desktop edition of [Submittal Go](../SubmittalGo), packaged with **Electron**.

The product flows match the web app (submittals, custom submittal, attachments, company documents). The intentional difference is **PDF text editing**, which uses native desktop capabilities:

- **Open PDF…** / **Save to disk…** via system file dialogs
- **System font list** for live preview
- **Embed TTF/OTF** into the saved PDF (`@pdf-lib/fontkit`)
- Same cover-and-edit overlay model as the web app, with richer typography on desktop

## Requirements

- Node.js 20+
- macOS / Windows / Linux

## Setup

```bash
cd ~/Documents/SubmittalGo-Desktop
cp .env.example .env
npm install
```

## Run (development)

```bash
npm run dev
```

This starts Next.js on port **3010** and opens the Electron window against it.

Web-only (no Electron shell):

```bash
npm run dev:web
```

## Project layout

| Path | Role |
|------|------|
| `electron/main.cjs` | Electron main process + IPC |
| `electron/storage.cjs` | Durable storage: atomic writes, Windows lock retries, app state |
| `electron/preload.cjs` | Secure `window.submittalDesktop` bridge |
| `app/` | Next.js UI (ported from Submittal Go) |
| `app/lib/desktop/bridge.ts` | Typed desktop API helpers |
| `app/pdf-edit/page.tsx` | PDF editor (desktop-enhanced) |
| `app/lib/durableState.ts` | Form, attachments list and page-edit state (stored under userData) |
| `app/lib/pdf/previewOverlayLayer.ts` | Edits on generated pages, re-applied on every build |

## Where data is stored (desktop)

Everything lives under the app's userData folder (`%APPDATA%\Submittal Go` on Windows,
`~/Library/Application Support/Submittal Go` on macOS), never in browser storage:

- `stored-files/` — attachments, custom documents, company documents, signatures/stamps
- `state/` — form fields, attachment list, custom submittal pages, page edits

Writes are atomic and the app waits for pending writes before quitting.

## Packaging (local)

Build the Next standalone server, then create installers with electron-builder:

```bash
# macOS .dmg + .zip (run on a Mac)
npm run dist:mac

# Windows .exe installer (run on Windows, or in CI)
npm run icons:win   # once, creates electron/assets/icon.ico
npm run dist:win

# Unpackaged app folder (faster smoke test)
npm run dist:dir
```

Installers land in the `release/` folder.

To try production mode without packaging:

```bash
npm run build:next
npm run electron:prod
```

## Release via GitHub

1. Commit your changes and push to GitHub.
2. Create and push a version tag:

```bash
git tag v0.1.0
git push origin v0.1.0
```

3. GitHub Actions (`.github/workflows/release.yml`) will:
   - Build the **Windows** installer on a Windows runner (**required** — this gates the Release)
   - Build the **macOS** installer on a Mac runner (best-effort; Mac failure does not block shipping)
   - Attach available installers to a new **GitHub Release** for that tag when Windows succeeds

4. Open **https://github.com/AmnahZia08/SubmittalGo-Desktop/releases** and download the installers.

### Notes for beginners

- You need a tag like `v0.1.0` — that is what triggers the release build.
- Windows is the priority target: a Release is published as soon as the Windows build succeeds.
- Mac/Windows builds run in the cloud; you do not need a Windows PC to ship a Windows installer.
- Unsigned builds may show Gatekeeper (Mac) or SmartScreen (Windows) warnings. Friends can still open them; public distribution usually needs paid code-signing certificates later.
