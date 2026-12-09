"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { imageObjectUrl } from "../lib/imageObjectUrl";
import { TrashIcon } from "./ActionIcons";
import {
  addImageAssets,
  listImageAssets,
  removeImageAsset,
  type ImageAsset,
  type ImageAssetKind,
} from "../lib/imageAssets";

type Props = {
  kind: ImageAssetKind;
  title: string;
  /** Called when the user picks an asset to place on the page. */
  onSelect: (asset: ImageAsset) => void;
  disabled?: boolean;
};

export function ImageAssetLibrary({ kind, title, onSelect, disabled = false }: Props) {
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [assets, setAssets] = useState<ImageAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (opts?: { quiet?: boolean }) => {
    if (!opts?.quiet) setLoading(true);
    setError(null);
    try {
      let assets: ImageAsset[];
      try {
        assets = await listImageAssets(kind);
      } catch {
        // One retry covers a briefly closed IndexedDB connection after an upload.
        await new Promise((resolve) => window.setTimeout(resolve, 50));
        assets = await listImageAssets(kind);
      }
      setAssets(assets);
    } catch {
      setAssets([]);
      setError("Could not load library.");
    } finally {
      if (!opts?.quiet) setLoading(false);
    }
  }, [kind]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  async function handleAdd(files: FileList | null) {
    if (!files || files.length === 0) return;
    // FileList is live — snapshot before clearing the input.
    const selected = Array.from(files);
    if (inputRef.current) inputRef.current.value = "";
    setBusy(true);
    setError(null);
    // Let React paint the busy message before work starts (cached uploads can finish in one tick).
    await new Promise<void>((resolve) => {
      requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
    });
    const startedAt = Date.now();
    try {
      await addImageAssets(kind, selected);
      await refresh({ quiet: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add images.");
    } finally {
      // Keep the status line visible long enough to read (later uploads are fast once the model is cached).
      const minVisibleMs = 2000;
      const elapsed = Date.now() - startedAt;
      if (elapsed < minVisibleMs) {
        await new Promise((resolve) => window.setTimeout(resolve, minVisibleMs - elapsed));
      }
      setBusy(false);
    }
  }

  async function handleRemove(id: string) {
    setBusy(true);
    setError(null);
    try {
      await removeImageAsset(id);
      await refresh({ quiet: true });
    } catch {
      setError("Could not remove image.");
    } finally {
      setBusy(false);
    }
  }

  const locked = disabled || busy;

  return (
    <div>
      <div className="flex w-full items-center justify-between gap-3">
        <div className="sg-label mb-0 min-w-0 flex-1">{title}</div>
        <label
          htmlFor={inputId}
          className={`ml-auto inline-flex h-5 shrink-0 cursor-pointer items-center rounded-md border border-[var(--sg-line)] bg-white/80 px-1.5 text-[10px] font-semibold leading-none text-[var(--sg-ink)] transition-colors hover:bg-black/[0.04] ${
            locked ? "pointer-events-none opacity-50" : ""
          }`}
        >
          Upload
        </label>
        <input
          id={inputId}
          ref={inputRef}
          type="file"
          accept="image/*,.png,.jpg,.jpeg,.webp,.gif,.bmp"
          multiple
          className="hidden"
          disabled={locked}
          onChange={(e) => void handleAdd(e.target.files)}
        />
      </div>
      <p className="mt-1 text-[11px] leading-snug text-[var(--sg-muted)]">
        JPG, JPEG, PNG, and other images work. Paper/white backgrounds are removed
        automatically and saved as transparent PNG. Click a thumbnail to place it.
      </p>

      <div className="mt-2 max-h-40 overflow-y-auto rounded-[0.75rem] border border-[var(--sg-line)] bg-white/70 p-1.5">
        {loading ? (
          <p className="px-1 py-2 text-xs text-[var(--sg-muted)]">Loading…</p>
        ) : assets.length === 0 ? (
          <p className="px-1 py-2 text-xs text-[var(--sg-muted)]">
            No {kind === "signature" ? "signatures" : "stamps"} yet.
          </p>
        ) : (
          <div className="grid grid-cols-3 gap-1.5">
            {assets.map((asset) => (
              <div key={asset.id} className="group/asset relative">
                <button
                  type="button"
                  disabled={locked}
                  title={asset.name}
                  onClick={() => onSelect(asset)}
                  className="flex aspect-square w-full items-center justify-center overflow-hidden rounded-md border border-[var(--sg-line)] bg-[repeating-conic-gradient(#eee_0%_25%,#fff_0%_50%)_50%/8px_8px] p-1 transition hover:border-[var(--sg-accent)] disabled:opacity-50"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={imageObjectUrl(asset.dataBase64, asset.mimeType)}
                    alt={asset.name}
                    className="max-h-full max-w-full object-contain"
                    draggable={false}
                  />
                </button>
                <button
                  type="button"
                  className="absolute right-0.5 top-0.5 inline-flex h-5 w-5 items-center justify-center rounded text-[var(--sg-muted)] opacity-0 transition-colors group-hover/asset:opacity-100 hover:bg-transparent hover:text-red-600 disabled:opacity-0"
                  aria-label={`Remove ${asset.name}`}
                  title="Remove"
                  disabled={locked}
                  onClick={(e) => {
                    e.stopPropagation();
                    void handleRemove(asset.id);
                  }}
                >
                  <TrashIcon />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
      {busy ? (
        <p className="mt-1.5 text-xs text-[var(--sg-muted)]">
          {kind === "signature"
            ? "Uploading signature. Please wait."
            : "Uploading stamp. Please wait."}
        </p>
      ) : null}
      {error ? <p className="mt-1.5 text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
