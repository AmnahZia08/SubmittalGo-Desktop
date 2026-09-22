# Submittal Go Desktop (Electron)

Desktop edition of [Submittal Go](../SubmittalGo), packaged with **Electron**.

The product flows match the web app (submittals, custom submittal, attachments, company documents, auth). The intentional difference is **PDF text editing**, which uses native desktop capabilities:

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
# Edit .env — for local Electron use localhost:3010 for WebAuthn:
#   WEBAUTHN_RP_ID=localhost
#   WEBAUTHN_ORIGIN=http://localhost:3010
npm install
```

## Run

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
| `electron/preload.cjs` | Secure `window.submittalDesktop` bridge |
| `app/` | Next.js UI (ported from Submittal Go) |
| `app/lib/desktop/bridge.ts` | Typed desktop API helpers |
| `app/pdf-edit/page.tsx` | PDF editor (desktop-enhanced) |
| `public/company-documents/` | Bundled company PDFs |

## Auth notes

Passkeys still work when the UI is served from `http://localhost:3010` with matching `WEBAUTHN_*` env vars. The optional env test-user password login also works the same as the web app.

## Packaging (later)

Production packaging (electron-builder + Next standalone) is not configured yet. Day-to-day use is `npm run dev` or `npm run build && npm start` with `npm run electron` against the local server.
