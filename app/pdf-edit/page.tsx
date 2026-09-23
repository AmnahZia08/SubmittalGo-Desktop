"use client";

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  applyTextOverlaysToPdf,
  fitOverlayBoxToText,
  isImageOverlay,
  overlayFontCss,
  overlayHasBurnContent,
  OVERLAY_FONTS,
  resolveOverlayFontId,
  resolveOverlayKind,
  resolveOverlayRotation,
  resolveOverlayTextAlign,
  type OverlayFontId,
  type OverlayTextAlign,
  type TextOverlay,
} from "../lib/pdf/textOverlays";
import {
  expandHitToParagraph,
  extractPageTextHits,
  hitTestText,
  overlayFromTextHit,
  type PdfTextHit,
} from "../lib/pdf/pdfTextHits";
import { notifyPdfEditSaved } from "../lib/pdf/pdfEditNav";
import {
  base64ToFile,
  fileToBase64,
  getDesktopApi,
  isDesktopApp,
} from "../lib/desktop/bridge";
import {
  measurePngBase64,
  type ImageAsset,
} from "../lib/imageAssets";
import { ImageAssetLibrary } from "../components/ImageAssetLibrary";
import { BrandMark } from "../components/Brand";
import { PdfThumb, ensurePdfWorker } from "../components/PdfThumb";
import { getFile, putFile } from "../lib/fileStore";
function PageLoading() {
  return (
    <div className="sg-page">
      <div className="sg-shell flex flex-1 items-center justify-center">
        <div className="sg-checking text-sm text-[var(--sg-muted)]">Loading…</div>
      </div>
    </div>
  );
}
const PREVIEW_WIDTH = 520;
const FONT_SIZES = [10, 12, 14, 16, 18, 24, 32];
const COLORS = ["#102033", "#0f766e", "#b42318", "#1d4ed8", "#ffffff"];
const BG_COLORS = ["#ffffff", "#f5f5f4", "#f8fafc", "#fffbeb", "#102033"];
const BORDER_COLORS = ["#102033", "#64748b", "#0f766e", "#b42318", "#1d4ed8"];
const BORDER_WIDTHS: { label: string; value: number }[] = [
  { label: "None", value: 0 },
  { label: "Thin", value: 0.75 },
  { label: "Medium", value: 1.5 },
  { label: "Thick", value: 3 },
];
const HISTORY_LIMIT = 50;

function AlignIconBars({
  variant,
}: {
  variant: "left" | "center" | "right";
}) {
  // Four pill bars: long, short, long, short — matching the provided align icons.
  const rows: { y: number; full: boolean }[] = [
    { y: 4, full: true },
    { y: 8, full: false },
    { y: 12, full: true },
    { y: 16, full: false },
  ];
  const fullW = 14;
  const shortW = 9;
  const left = 3;
  const rightEdge = left + fullW;

  return (
    <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden className="block">
      {rows.map((row) => {
        const w = row.full ? fullW : shortW;
        const x =
          variant === "center"
            ? left + (fullW - w) / 2
            : variant === "right"
              ? rightEdge - w
              : left;
        return (
          <rect
            key={row.y}
            x={x}
            y={row.y}
            width={w}
            height={2.2}
            rx={1.1}
            fill="currentColor"
          />
        );
      })}
    </svg>
  );
}

function AlignLeftIcon() {
  return <AlignIconBars variant="left" />;
}

function AlignCenterIcon() {
  return <AlignIconBars variant="center" />;
}

function AlignRightIcon() {
  return <AlignIconBars variant="right" />;
}

type DragMode =
  | { type: "move"; id: string; offsetX: number; offsetY: number }
  | { type: "resize"; id: string; startX: number; startY: number; origW: number; origH: number }
  | {
      type: "rotate";
      id: string;
      centerX: number;
      centerY: number;
      startRotation: number;
      startPointerAngle: number;
    };

function pointerAngleDeg(cx: number, cy: number, x: number, y: number): number {
  return (Math.atan2(y - cy, x - cx) * 180) / Math.PI;
}

function normalizeDegrees(value: number): number {
  return ((value % 360) + 360) % 360;
}

function cloneOverlays(list: TextOverlay[]): TextOverlay[] {
  return list.map((o) => ({ ...o }));
}

/** Text/style only — untouched drafts discard even after a tiny nudge. */
function overlayContentEqual(a: TextOverlay, b: TextOverlay): boolean {
  return (
    resolveOverlayKind(a) === resolveOverlayKind(b) &&
    a.text === b.text &&
    a.dateText === b.dateText &&
    a.imageBase64 === b.imageBase64 &&
    a.imageMime === b.imageMime &&
    a.fontSize === b.fontSize &&
    resolveOverlayFontId(a) === resolveOverlayFontId(b) &&
    a.color === b.color &&
    a.backgroundColor === b.backgroundColor &&
    !!a.bold === !!b.bold &&
    !!a.italic === !!b.italic &&
    !!a.underline === !!b.underline &&
    resolveOverlayTextAlign(a) === resolveOverlayTextAlign(b) &&
    (a.borderWidth ?? 0) === (b.borderWidth ?? 0) &&
    (a.borderColor ?? "#102033") === (b.borderColor ?? "#102033")
  );
}

function overlayGeometryEqual(a: TextOverlay, b: TextOverlay): boolean {
  return (
    a.x === b.x &&
    a.y === b.y &&
    a.boxW === b.boxW &&
    a.boxH === b.boxH &&
    resolveOverlayRotation(a) === resolveOverlayRotation(b)
  );
}

/** True when the overlay is still an untouched draft (no text/style or size/position edits). */
function overlayDraftUnchanged(current: TextOverlay, draft: TextOverlay): boolean {
  return overlayContentEqual(current, draft) && overlayGeometryEqual(current, draft);
}

const DEFAULT_BOX_W = 0.22;
const DEFAULT_BOX_H = 0.045;

function newOverlay(page: number, centerX: number, centerY: number): TextOverlay {
  const boxW = DEFAULT_BOX_W;
  const boxH = DEFAULT_BOX_H;
  return {
    id: crypto.randomUUID(),
    page,
    x: Math.min(0.98 - boxW, Math.max(0.01, centerX - boxW / 2)),
    y: Math.min(0.98 - boxH, Math.max(0.01, centerY - boxH / 2)),
    boxW,
    boxH,
    text: "",
    fontSize: 14,
    fontFamily: "helvetica",
    color: "#102033",
    backgroundColor: "#ffffff",
    bold: false,
    italic: false,
    underline: false,
    textAlign: "left",
    borderWidth: 0,
    borderColor: "#102033",
    kind: "text",
  };
}

async function newImageOverlay(
  kind: "signature" | "stamp",
  asset: ImageAsset,
  page: number,
  pageWidth: number,
  pageHeight: number,
  dateText = "",
): Promise<TextOverlay> {
  const size = await measurePngBase64(asset.dataBase64);
  const targetW = kind === "stamp" ? 0.18 : 0.28;
  const aspect = size.height / Math.max(1, size.width);
  // Convert pixel aspect into normalized page fractions.
  let boxW = targetW;
  let boxH = boxW * aspect * (pageWidth / Math.max(1, pageHeight));
  if (boxH > 0.22) {
    boxH = 0.22;
    boxW = boxH / aspect / (pageWidth / Math.max(1, pageHeight));
  }
  // Leave room under signatures for an optional date line.
  if (kind === "signature") {
    boxH = Math.min(0.28, boxH * 1.22);
  }
  const centerX = 0.5;
  const centerY = 0.62;
  return {
    id: crypto.randomUUID(),
    page,
    x: Math.min(0.98 - boxW, Math.max(0.01, centerX - boxW / 2)),
    y: Math.min(0.98 - boxH, Math.max(0.01, centerY - boxH / 2)),
    boxW,
    boxH,
    text: "",
    fontSize: kind === "signature" ? 11 : 14,
    fontFamily: "helvetica",
    color: "#102033",
    backgroundColor: undefined,
    bold: false,
    italic: false,
    underline: false,
    textAlign: "center",
    borderWidth: 0,
    borderColor: "#102033",
    kind,
    imageBase64: asset.dataBase64,
    imageMime: "image/png",
    dateText: kind === "signature" ? dateText : undefined,
  };
}

export default function PdfEditPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <PdfEditInner />
    </Suspense>
  );
}

/**
 * Overlay text editor for a stored PDF.
 * Click existing text to cover-and-edit it, or double-click empty space for a new box.
 * Does not rewrite embedded PDF text operators.
 */
function PdfEditInner() {
  const router = useRouter();
  const searchParams = useSearchParams();

  const fileId = searchParams.get("fileId")?.trim() ?? "";
  const returnTo = searchParams.get("returnTo")?.trim() || "/submittal-go";
  const nodeId = searchParams.get("nodeId")?.trim() ?? "";
  const name = searchParams.get("name")?.trim() || "Document";
  const initialPage = Math.max(1, Number.parseInt(searchParams.get("page") ?? "1", 10) || 1);

  const [file, setFile] = useState<File | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pageCount, setPageCount] = useState(1);
  const [page, setPage] = useState(initialPage);
  const [overlays, setOverlays] = useState<TextOverlay[]>([]);
  const [history, setHistory] = useState<TextOverlay[][]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [drag, setDrag] = useState<DragMode | null>(null);
  const [textHits, setTextHits] = useState<PdfTextHit[]>([]);
  const [hoverHit, setHoverHit] = useState<PdfTextHit | null>(null);
  const [pageSize, setPageSize] = useState({ width: 612, height: 792 });
  const [systemFonts, setSystemFonts] = useState<string[]>([]);
  const [desktopMode] = useState(() => isDesktopApp());
  const stageRef = useRef<HTMLDivElement | null>(null);
  const overlaysRef = useRef(overlays);
  overlaysRef.current = overlays;

  useEffect(() => {
    void ensurePdfWorker();
  }, []);

  useEffect(() => {
    if (!desktopMode) return;
    const api = getDesktopApi();
    if (!api) return;
    let cancelled = false;
    void (async () => {
      const res = await api.listSystemFonts();
      if (!cancelled && res.ok) setSystemFonts(res.fonts.slice(0, 400));
    })();
    return () => {
      cancelled = true;
    };
  }, [desktopMode]);

  useEffect(() => {
    if (!fileId) {
      setLoadError("Missing document id.");
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const stored = await getFile(fileId);
        if (cancelled) return;
        if (!stored) {
          setLoadError("Document not found. Go back and try Edit again.");
          return;
        }
        setFile(stored);
        setLoadError(null);
      } catch {
        if (!cancelled) setLoadError("Failed to load document.");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [fileId]);

  useEffect(() => {
    if (!file) {
      setTextHits([]);
      setHoverHit(null);
      return;
    }
    let cancelled = false;
    setHoverHit(null);
    void (async () => {
      try {
        const { hits, pageWidth, pageHeight } = await extractPageTextHits(file, page);
        if (!cancelled) {
          setTextHits(hits);
          setPageSize({ width: pageWidth, height: pageHeight });
        }
      } catch {
        if (!cancelled) setTextHits([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file, page]);

  const pushHistory = useCallback(() => {
    setHistory((prev) => [...prev.slice(-(HISTORY_LIMIT - 1)), cloneOverlays(overlaysRef.current)]);
  }, []);

  const setOverlaysTracked = useCallback(
    (updater: TextOverlay[] | ((prev: TextOverlay[]) => TextOverlay[])) => {
      pushHistory();
      setOverlays((prev) => (typeof updater === "function" ? updater(prev) : updater));
    },
    [pushHistory],
  );

  const undo = useCallback(() => {
    setHistory((prev) => {
      if (prev.length === 0) return prev;
      const nextHistory = prev.slice(0, -1);
      const snapshot = prev[prev.length - 1];
      if (snapshot) setOverlays(cloneOverlays(snapshot));
      return nextHistory;
    });
  }, []);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inField = tag === "TEXTAREA" || tag === "INPUT";
      const mod = e.metaKey || e.ctrlKey;

      if (mod && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (inField) return;
        e.preventDefault();
        undo();
        return;
      }

      if (inField || !selectedId) return;
      if (
        e.key !== "ArrowLeft" &&
        e.key !== "ArrowRight" &&
        e.key !== "ArrowUp" &&
        e.key !== "ArrowDown"
      ) {
        return;
      }

      const stage = stageRef.current;
      if (!stage) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      e.preventDefault();
      const stepX = 1 / rect.width;
      const stepY = 1 / rect.height;
      let dx = 0;
      let dy = 0;
      if (e.key === "ArrowLeft") dx = -stepX;
      if (e.key === "ArrowRight") dx = stepX;
      if (e.key === "ArrowUp") dy = -stepY;
      if (e.key === "ArrowDown") dy = stepY;

      setOverlaysTracked((prev) =>
        prev.map((o) => {
          if (o.id !== selectedId) return o;
          return {
            ...o,
            x: Math.min(0.98 - o.boxW, Math.max(0.01, o.x + dx)),
            y: Math.min(0.98 - o.boxH, Math.max(0.01, o.y + dy)),
          };
        }),
      );
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [undo, selectedId, setOverlaysTracked]);

  const pageOverlays = useMemo(
    () => overlays.filter((o) => o.page === page),
    [overlays, page],
  );

  const selected = overlays.find((o) => o.id === selectedId) ?? null;

  const updateSelected = useCallback(
    (patch: Partial<TextOverlay>, opts?: { track?: boolean }) => {
      if (!selectedId) return;
      const apply = (prev: TextOverlay[]) =>
        prev.map((o) => {
          if (o.id !== selectedId) return o;
          const next = { ...o, ...patch };
          if ("backgroundColor" in patch && patch.backgroundColor === undefined) {
            delete next.backgroundColor;
          }
          const affectsBox =
            "text" in patch ||
            "fontSize" in patch ||
            "fontFamily" in patch ||
            "bold" in patch ||
            "italic" in patch;
          if (affectsBox && !("boxW" in patch) && !("boxH" in patch)) {
            const fitted = fitOverlayBoxToText(
              next,
              pageSize.width,
              pageSize.height,
            );
            next.boxW = Math.max(next.boxW, fitted.boxW);
            next.boxH = Math.max(next.boxH, fitted.boxH);
          }
          return next;
        });
      if (opts?.track === false) {
        setOverlays(apply);
      } else {
        setOverlaysTracked(apply);
      }
    },
    [selectedId, setOverlaysTracked, pageSize.width, pageSize.height],
  );

  const textEditBaseline = useRef<TextOverlay[] | null>(null);
  /** Snapshot of a newly placed overlay; discarded on deselect if unchanged. */
  const draftBaselineRef = useRef<TextOverlay | null>(null);

  function deleteOverlay(id: string) {
    if (draftBaselineRef.current?.id === id) draftBaselineRef.current = null;
    setOverlaysTracked((prev) => prev.filter((o) => o.id !== id));
    setSelectedId((cur) => (cur === id ? null : cur));
  }

  /** Drop the current draft overlay when the user leaves it without editing. */
  function discardUnchangedDraft(exceptId?: string | null) {
    const draft = draftBaselineRef.current;
    if (!draft || draft.id === exceptId) return;
    draftBaselineRef.current = null;
    if (isImageOverlay(draft)) return;
    const current = overlaysRef.current.find((o) => o.id === draft.id);
    if (!current || !overlayDraftUnchanged(current, draft)) return;
    setOverlays((prev) => prev.filter((o) => o.id !== draft.id));
  }

  function selectOverlay(id: string | null, draft?: TextOverlay | null) {
    discardUnchangedDraft(id);
    if (draft) {
      draftBaselineRef.current = { ...draft };
    } else if (draftBaselineRef.current?.id !== id) {
      draftBaselineRef.current = null;
    }
    setSelectedId(id);
  }

  function addTextbox() {
    const overlay = newOverlay(page, 0.5, 0.45);
    setOverlays((prev) => [...prev, overlay]);
    selectOverlay(overlay.id, overlay);
  }

  async function placeImageAsset(kind: "signature" | "stamp", asset: ImageAsset) {
    const overlay = await newImageOverlay(
      kind,
      asset,
      page,
      pageSize.width,
      pageSize.height,
      "",
    );
    pushHistory();
    setOverlays((prev) => [...prev, overlay]);
    // Don't mark as draft — images are intentional even before move/resize.
    selectOverlay(overlay.id);
  }

  function stageNormPoint(e: { clientX: number; clientY: number }) {
    const stage = stageRef.current;
    if (!stage) return null;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: (e.clientX - rect.left) / rect.width,
      y: (e.clientY - rect.top) / rect.height,
    };
  }

  function resolveTextHitAt(x: number, y: number): PdfTextHit | null {
    const seed = hitTestText(textHits, x, y);
    if (!seed) return null;
    return expandHitToParagraph(textHits, seed);
  }

  function onStageClick(e: React.MouseEvent<HTMLDivElement>) {
    if (drag) return;
    // Pointer-up after resize/move synthesizes a click on the stage — ignore it.
    if (suppressStageClickRef.current) {
      suppressStageClickRef.current = false;
      return;
    }
    if ((e.target as HTMLElement).closest("[data-overlay]")) return;

    const pt = stageNormPoint(e);
    if (pt) {
      const hit = resolveTextHitAt(pt.x, pt.y);
      if (hit) {
        const overlay = overlayFromTextHit(
          page,
          hit,
          pageSize.width,
          pageSize.height,
        );
        // Draft until edited — no history until first real change.
        setOverlays((prev) => [...prev, overlay]);
        selectOverlay(overlay.id, overlay);
        setHoverHit(null);
        return;
      }
    }
    selectOverlay(null);
  }

  function onStageDoubleClick(e: React.MouseEvent<HTMLDivElement>) {
    if (drag) return;
    const stage = stageRef.current;
    if (!stage) return;
    if ((e.target as HTMLElement).closest("[data-overlay]")) return;

    const pt = stageNormPoint(e);
    if (!pt) return;
    // Empty space only — text hits are handled on single click.
    if (resolveTextHitAt(pt.x, pt.y)) return;

    const overlay = newOverlay(page, pt.x, pt.y);
    const fitted = fitOverlayBoxToText(overlay, pageSize.width, pageSize.height);
    overlay.boxW = fitted.boxW;
    overlay.boxH = Math.max(overlay.boxH, fitted.boxH);
    setOverlays((prev) => [...prev, overlay]);
    selectOverlay(overlay.id, overlay);
  }

  const dragStartSnapshot = useRef<TextOverlay[] | null>(null);
  const suppressStageClickRef = useRef(false);

  function beginMove(e: React.PointerEvent, id: string) {
    e.stopPropagation();
    selectOverlay(id);
    dragStartSnapshot.current = cloneOverlays(overlaysRef.current);
    const stage = stageRef.current;
    const overlay = overlaysRef.current.find((o) => o.id === id);
    if (!stage || !overlay) return;
    const rect = stage.getBoundingClientRect();
    const pointerX = (e.clientX - rect.left) / rect.width;
    const pointerY = (e.clientY - rect.top) / rect.height;
    setDrag({
      type: "move",
      id,
      offsetX: pointerX - overlay.x,
      offsetY: pointerY - overlay.y,
    });
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  }

  function beginResize(e: React.PointerEvent, overlay: TextOverlay) {
    e.stopPropagation();
    e.preventDefault();
    selectOverlay(overlay.id);
    dragStartSnapshot.current = cloneOverlays(overlaysRef.current);
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    setDrag({
      type: "resize",
      id: overlay.id,
      startX: (e.clientX - rect.left) / rect.width,
      startY: (e.clientY - rect.top) / rect.height,
      origW: overlay.boxW,
      origH: overlay.boxH,
    });
    stage.setPointerCapture?.(e.pointerId);
  }

  function beginRotate(e: React.PointerEvent, overlay: TextOverlay) {
    e.stopPropagation();
    e.preventDefault();
    selectOverlay(overlay.id);
    dragStartSnapshot.current = cloneOverlays(overlaysRef.current);
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    const pointerX = (e.clientX - rect.left) / rect.width;
    const pointerY = (e.clientY - rect.top) / rect.height;
    const centerX = overlay.x + overlay.boxW / 2;
    const centerY = overlay.y + overlay.boxH / 2;
    setDrag({
      type: "rotate",
      id: overlay.id,
      centerX,
      centerY,
      startRotation: resolveOverlayRotation(overlay),
      startPointerAngle: pointerAngleDeg(centerX, centerY, pointerX, pointerY),
    });
    stage.setPointerCapture?.(e.pointerId);
  }

  function onStagePointerMove(e: React.PointerEvent<HTMLDivElement>) {
    if (!stageRef.current) return;

    if (!drag) {
      if ((e.target as HTMLElement).closest("[data-overlay]")) {
        if (hoverHit) setHoverHit(null);
        return;
      }
      const pt = stageNormPoint(e);
      if (!pt) return;
      const next = resolveTextHitAt(pt.x, pt.y);
      setHoverHit((prev) => {
        if (!prev && !next) return prev;
        if (prev && next && prev.id === next.id && prev.text === next.text) return prev;
        return next;
      });
      return;
    }

    const rect = stageRef.current.getBoundingClientRect();
    const x = Math.min(0.98, Math.max(0.01, (e.clientX - rect.left) / rect.width));
    const y = Math.min(0.98, Math.max(0.01, (e.clientY - rect.top) / rect.height));

    if (drag.type === "move") {
      setOverlays((prev) =>
        prev.map((o) => {
          if (o.id !== drag.id) return o;
          return {
            ...o,
            x: Math.min(0.98 - o.boxW, Math.max(0.01, x - drag.offsetX)),
            y: Math.min(0.98 - o.boxH, Math.max(0.01, y - drag.offsetY)),
          };
        }),
      );
      return;
    }

    if (drag.type === "rotate") {
      const angle = pointerAngleDeg(drag.centerX, drag.centerY, x, y);
      const next = normalizeDegrees(
        drag.startRotation + (angle - drag.startPointerAngle),
      );
      setOverlays((prev) =>
        prev.map((o) => (o.id === drag.id ? { ...o, rotation: next } : o)),
      );
      return;
    }

    const nextW = Math.max(0, Math.min(0.95 - 0.01, drag.origW + (x - drag.startX)));
    const nextH = Math.max(0, Math.min(0.95 - 0.01, drag.origH + (y - drag.startY)));
    setOverlays((prev) =>
      prev.map((o) => {
        if (o.id !== drag.id) return o;
        return {
          ...o,
          boxW: Math.min(nextW, 0.98 - o.x),
          boxH: Math.min(nextH, 0.98 - o.y),
        };
      }),
    );
  }

  function endPointerGesture() {
    if (drag) {
      suppressStageClickRef.current = true;
      if (dragStartSnapshot.current) {
        const start = dragStartSnapshot.current.find((o) => o.id === drag.id);
        const cur = overlaysRef.current.find((o) => o.id === drag.id);
        // Move/resize counts as an edit — keep empty or unedited-text drafts.
        if (
          start &&
          cur &&
          !overlayGeometryEqual(start, cur) &&
          draftBaselineRef.current?.id === drag.id
        ) {
          draftBaselineRef.current = null;
        }
        setHistory((prev) => [
          ...prev.slice(-(HISTORY_LIMIT - 1)),
          dragStartSnapshot.current!,
        ]);
      }
    }
    dragStartSnapshot.current = null;
    setDrag(null);
  }

  async function save() {
    if (!file || !fileId) return;
    // Never burn in a draft the user never edited (text/style or geometry).
    const draft = draftBaselineRef.current;
    let toSave = overlays;
    if (draft) {
      const current = overlays.find((o) => o.id === draft.id);
      if (current && overlayDraftUnchanged(current, draft)) {
        toSave = overlays.filter((o) => o.id !== draft.id);
        draftBaselineRef.current = null;
        setOverlays(toSave);
        setSelectedId(null);
      }
    }
    // Drop empty text overlays; keep signatures/stamps.
    toSave = toSave.filter(overlayHasBurnContent);
    setSaving(true);
    try {
      const { file: edited, stillOverLimit } = await applyTextOverlaysToPdf(
        file,
        toSave,
      );
      await putFile(fileId, edited);
      notifyPdfEditSaved(fileId, nodeId || undefined);

      const desktop = getDesktopApi();
      if (desktop) {
        const dataBase64 = await fileToBase64(edited);
        const saved = await desktop.savePdf({
          dataBase64,
          defaultName: name.endsWith(".pdf") ? name : `${name || "document"}.pdf`,
        });
        if (saved.ok && saved.path) {
          void desktop.showItemInFolder(saved.path);
        }
      }

      if (stillOverLimit) {
        const mb = (edited.size / (1024 * 1024)).toFixed(1);
        window.alert(
          `Saved, but the PDF is still about ${mb} MB after compression (limit 10 MB). Quality was reduced as much as possible.`,
        );
      }

      const openedByScript = Boolean(window.opener);
      if (openedByScript) {
        try {
          window.opener?.focus();
        } catch {
          // ignore
        }
        window.close();
      }

      const params = new URLSearchParams();
      params.set("edited", fileId);
      if (nodeId) params.set("nodeId", nodeId);
      router.push(`${returnTo}?${params.toString()}`);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Failed to save edits.");
    } finally {
      setSaving(false);
    }
  }

  async function openDesktopPdf() {
    const desktop = getDesktopApi();
    if (!desktop || !fileId) return;
    const res = await desktop.openPdf();
    if (!res.ok || res.files.length === 0) return;
    const first = res.files[0]!;
    const opened = base64ToFile(first.dataBase64, first.name);
    await putFile(fileId, opened);
    setFile(opened);
    setOverlays([]);
    setHistory([]);
    setSelectedId(null);
    setPage(1);
  }

  function cancel() {
    router.push(returnTo);
  }

  return (
    <div className="sg-page !overflow-y-auto">
      <div className="sg-shell sg-shell-xl">
        <div className="sg-panel">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div>
              <BrandMark href={returnTo} />
              <h1 className="sg-title mt-5">
                Edit document{desktopMode ? " (Desktop)" : ""}
              </h1>
              <p className="sg-subtitle">
                {desktopMode
                  ? "Desktop editing: use system fonts, native Open/Save dialogs, and richer overlay text tools. Click PDF text to cover-and-edit, or Add textbox for a new box."
                  : "Click a line or paragraph to cover and edit it, or use Add textbox for a new box. Leave an overlay unchanged to keep the original PDF text. Match the background to the page to hide what is underneath."}
              </p>
              <p className="mt-2 text-sm font-semibold text-[var(--sg-ink)]">{name}</p>
            </div>
            <div className="flex shrink-0 flex-row items-center gap-2">
              {desktopMode ? (
                <button
                  type="button"
                  onClick={() => void openDesktopPdf()}
                  className="sg-btn sg-btn-secondary h-10"
                >
                  Open PDF…
                </button>
              ) : null}
              <button type="button" onClick={cancel} className="sg-btn sg-btn-secondary h-10">
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || !file}
                onClick={() => void save()}
                className="sg-btn sg-btn-primary h-10"
              >
                {saving ? "Saving…" : desktopMode ? "Save to disk…" : "Save"}
              </button>
            </div>
          </div>

          <div className="sg-divider" />

          {loadError ? (
            <div className="sg-alert sg-alert-error">{loadError}</div>
          ) : !file ? (
            <div className="sg-empty sg-checking">Loading document…</div>
          ) : (
            <div className="grid gap-6 lg:grid-cols-[1fr_260px]">
              <div>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="sg-btn sg-btn-secondary h-9 text-xs"
                      disabled={page <= 1}
                      onClick={() => {
                        selectOverlay(null);
                        setPage((p) => Math.max(1, p - 1));
                      }}
                    >
                      Previous
                    </button>
                    <span className="text-sm text-[var(--sg-muted)]">
                      Page {page} of {pageCount}
                    </span>
                    <button
                      type="button"
                      className="sg-btn sg-btn-secondary h-9 text-xs"
                      disabled={page >= pageCount}
                      onClick={() => {
                        selectOverlay(null);
                        setPage((p) => Math.min(pageCount, p + 1));
                      }}
                    >
                      Next
                    </button>
                  </div>
                  <button
                    type="button"
                    className="sg-btn sg-btn-secondary h-9 text-xs"
                    onClick={addTextbox}
                  >
                    Add textbox
                  </button>
                </div>

                <div
                  ref={stageRef}
                  className={`relative inline-block max-w-full select-none overflow-visible rounded-[1rem] border border-[var(--sg-line)] bg-white shadow-sm ${
                    hoverHit ? "cursor-text" : "cursor-default"
                  }`}
                  onClick={onStageClick}
                  onDoubleClick={onStageDoubleClick}
                  onPointerMove={onStagePointerMove}
                  onPointerLeave={() => setHoverHit(null)}
                  onPointerUp={endPointerGesture}
                  onPointerCancel={endPointerGesture}
                >
                  <div className="overflow-hidden rounded-[1rem]">
                    <PdfThumb
                      file={file}
                      pageNumber={page}
                      width={PREVIEW_WIDTH}
                      fit="page"
                      className="block"
                    />
                  </div>
                  <PageCountProbe file={file} onCount={setPageCount} />

                  {hoverHit ? (
                    <div
                      aria-hidden
                      className="pointer-events-none absolute z-[5] rounded-sm border border-dashed border-[var(--sg-accent)]"
                      style={{
                        left: `${hoverHit.x * 100}%`,
                        top: `${hoverHit.y * 100}%`,
                        width: `${hoverHit.boxW * 100}%`,
                        height: `${hoverHit.boxH * 100}%`,
                        background:
                          "color-mix(in oklab, var(--sg-accent) 12%, transparent)",
                      }}
                    />
                  ) : null}

                  {pageOverlays.map((overlay) => {
                    const previewFont = Math.max(
                      2,
                      (overlay.fontSize * PREVIEW_WIDTH) / pageSize.width,
                    );
                    const borderW = overlay.borderWidth ?? 0;
                    const isSelected = selectedId === overlay.id;
                    const multiLine = overlay.text.includes("\n");
                    const image = isImageOverlay(overlay);
                    const dateLabel =
                      resolveOverlayKind(overlay) === "signature"
                        ? overlay.dateText?.trim() || ""
                        : "";
                    const rotation = resolveOverlayRotation(overlay);
                    return (
                      <div
                        key={overlay.id}
                        data-overlay
                        role="button"
                        tabIndex={0}
                        onPointerDown={(e) => beginMove(e, overlay.id)}
                        onClick={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        className={`group absolute cursor-grab ${
                          isSelected ? "z-20 ring-2 ring-[var(--sg-accent)]" : "z-10"
                        }`}
                        style={{
                          left: `${overlay.x * 100}%`,
                          top: `${overlay.y * 100}%`,
                          width: `${overlay.boxW * 100}%`,
                          height: `${overlay.boxH * 100}%`,
                          color: overlay.color,
                          fontSize: previewFont,
                          fontFamily: image ? "Helvetica, Arial, sans-serif" : overlayFontCss(overlay),
                          fontWeight: overlay.bold ? 700 : 400,
                          fontStyle: overlay.italic ? "italic" : "normal",
                          textDecoration: overlay.underline ? "underline" : "none",
                          textAlign: resolveOverlayTextAlign(overlay),
                          lineHeight: multiLine ? 1.25 : 1,
                          whiteSpace: multiLine ? "pre-wrap" : "nowrap",
                          overflow: "visible",
                          padding: 0,
                          margin: 0,
                          background: overlay.backgroundColor
                            ? overlay.backgroundColor
                            : "transparent",
                          borderStyle: borderW > 0 ? "solid" : "none",
                          borderWidth: borderW > 0 ? Math.max(1, borderW) : 0,
                          borderColor: overlay.borderColor || "#102033",
                          boxSizing: "border-box",
                          borderRadius: 0,
                          transform: rotation ? `rotate(${rotation}deg)` : undefined,
                          transformOrigin: "center center",
                        }}
                      >
                        {image && overlay.imageBase64 ? (
                          <div className="flex h-full w-full flex-col">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={`data:${overlay.imageMime ?? "image/png"};base64,${overlay.imageBase64}`}
                              alt=""
                              draggable={false}
                              className="min-h-0 w-full flex-1 object-contain object-top"
                              style={{
                                maxHeight: dateLabel ? "78%" : "100%",
                              }}
                            />
                            {dateLabel ? (
                              <div
                                className="shrink-0 truncate text-center leading-tight"
                                style={{ fontSize: previewFont }}
                              >
                                {dateLabel}
                              </div>
                            ) : null}
                          </div>
                        ) : (
                          overlay.text
                        )}

                        <button
                          type="button"
                          aria-label="Delete overlay"
                          title="Delete"
                          className={`absolute -left-2.5 -top-2.5 z-30 flex h-4 w-4 items-center justify-center rounded-full bg-[#dc2626] text-[10px] font-bold leading-none text-white shadow-sm ${
                            isSelected
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
                          }`}
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            deleteOverlay(overlay.id);
                          }}
                        >
                          ×
                        </button>

                        <div
                          role="presentation"
                          title="Rotate"
                          aria-label="Rotate"
                          className={`absolute -right-2.5 -top-2.5 z-40 flex h-5 w-5 touch-none cursor-grab items-center justify-center rounded-full border border-[var(--sg-line)] bg-white text-[var(--sg-accent)] shadow-sm ${
                            drag?.type === "rotate" && drag.id === overlay.id
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100"
                          }`}
                          onPointerDown={(e) => beginRotate(e, overlay)}
                        >
                          <svg
                            viewBox="0 0 24 24"
                            width="12"
                            height="12"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden
                          >
                            <path d="M21 12a9 9 0 1 1-3-6.7" />
                            <path d="M21 3v6h-6" />
                          </svg>
                        </div>

                        <div
                          role="presentation"
                          aria-hidden
                          title="Resize"
                          className={`absolute -bottom-2 -right-2 z-40 h-6 w-6 touch-none cursor-se-resize ${
                            drag?.type === "resize" && drag.id === overlay.id
                              ? "opacity-100"
                              : "opacity-0 group-hover:opacity-100"
                          }`}
                          onPointerDown={(e) => beginResize(e, overlay)}
                        >
                          <span className="pointer-events-none absolute bottom-1 right-1 h-2.5 w-2.5 border-b-2 border-r-2 border-[var(--sg-accent)]" />
                        </div>
                      </div>
                    );
                  })}
                </div>
                <p className="mt-2 text-xs text-[var(--sg-muted)]">
                  Click PDF text to edit, or Add textbox. Place a signature or stamp from the
                  sidebar. Drag to move, top-right to rotate, bottom-right to resize.
                </p>
              </div>

              <div className="space-y-4 rounded-[1rem] border border-[var(--sg-line)] bg-white/60 p-4">
                <div className="sg-section-title">Selected</div>
                {!selected ? (
                  <p className="text-sm text-[var(--sg-muted)]">
                    Select an overlay on the page, or place a signature / stamp below.
                  </p>
                ) : isImageOverlay(selected) ? (
                  <>
                    <div className="overflow-hidden rounded-md border border-[var(--sg-line)] bg-[repeating-conic-gradient(#eee_0%_25%,#fff_0%_50%)_50%/8px_8px] p-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`data:${selected.imageMime ?? "image/png"};base64,${selected.imageBase64}`}
                        alt=""
                        className="mx-auto max-h-28 object-contain"
                      />
                    </div>
                    <p className="text-xs text-[var(--sg-muted)]">
                      {resolveOverlayKind(selected) === "stamp"
                        ? "Company stamp — drag and resize on the page."
                        : "Signature — drag and resize on the page."}
                    </p>
                    {resolveOverlayKind(selected) === "signature" ? (
                      <div>
                        <label className="sg-label" htmlFor="signature-date">
                          Date under signature
                        </label>
                        <p className="mt-0.5 text-[11px] text-[var(--sg-muted)]">
                          Optional. Leave empty to hide the date.
                        </p>
                        <div className="mt-1 flex gap-2">
                          <input
                            id="signature-date"
                            type="text"
                            className="sg-input"
                            placeholder="e.g. 23 Sep 2026"
                            value={selected.dateText ?? ""}
                            onChange={(e) =>
                              updateSelected({ dateText: e.target.value }, { track: false })
                            }
                            onFocus={() => {
                              textEditBaseline.current = cloneOverlays(overlaysRef.current);
                            }}
                            onBlur={() => {
                              if (textEditBaseline.current) {
                                setHistory((prev) => [
                                  ...prev.slice(-(HISTORY_LIMIT - 1)),
                                  textEditBaseline.current!,
                                ]);
                                textEditBaseline.current = null;
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="sg-btn sg-btn-secondary h-11 shrink-0 px-3 text-xs"
                            onClick={() => {
                              const today = new Date().toLocaleDateString(undefined, {
                                day: "numeric",
                                month: "short",
                                year: "numeric",
                              });
                              updateSelected({ dateText: today });
                            }}
                          >
                            Today
                          </button>
                        </div>
                      </div>
                    ) : null}
                    <button
                      type="button"
                      className="sg-btn sg-btn-secondary h-9 w-full text-xs"
                      onClick={() => deleteOverlay(selected.id)}
                    >
                      Remove from page
                    </button>
                  </>
                ) : (
                  <>
                    <div>
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <label className="sg-label mb-0" htmlFor="overlay-text">
                          Text
                        </label>
                        <div
                          className="flex items-center gap-0.5"
                          role="group"
                          aria-label="Text alignment"
                        >
                          {(
                            [
                              { align: "left" as const, title: "Align left", Icon: AlignLeftIcon },
                              {
                                align: "center" as const,
                                title: "Align center",
                                Icon: AlignCenterIcon,
                              },
                              {
                                align: "right" as const,
                                title: "Align right",
                                Icon: AlignRightIcon,
                              },
                            ] as const
                          ).map(({ align, title, Icon }) => {
                            const active = resolveOverlayTextAlign(selected) === align;
                            return (
                              <button
                                key={align}
                                type="button"
                                title={title}
                                aria-label={title}
                                aria-pressed={active}
                                onClick={() =>
                                  updateSelected({ textAlign: align as OverlayTextAlign })
                                }
                                className={`flex h-5 w-5 items-center justify-center rounded transition-colors ${
                                  active
                                    ? "bg-[color-mix(in_oklab,var(--sg-accent)_18%,transparent)] text-[var(--sg-accent)]"
                                    : "text-[var(--sg-ink)] hover:bg-black/[0.04]"
                                }`}
                              >
                                <Icon />
                              </button>
                            );
                          })}
                        </div>
                      </div>
                      <textarea
                        id="overlay-text"
                        className="sg-input min-h-[6rem] !h-auto !py-2"
                        style={{ textAlign: resolveOverlayTextAlign(selected) }}
                        value={selected.text}
                        onFocus={() => {
                          textEditBaseline.current = cloneOverlays(overlaysRef.current);
                        }}
                        onBlur={() => {
                          if (textEditBaseline.current) {
                            setHistory((prev) => [
                              ...prev.slice(-(HISTORY_LIMIT - 1)),
                              textEditBaseline.current!,
                            ]);
                            textEditBaseline.current = null;
                          }
                        }}
                        onChange={(e) =>
                          updateSelected({ text: e.target.value }, { track: false })
                        }
                      />
                    </div>
                    <div>
                      <label className="sg-label" htmlFor="overlay-font">
                        Font
                      </label>
                      <select
                        id="overlay-font"
                        className="sg-input mt-1"
                        value={
                          selected.customFontCss
                            ? `sys:${selected.customFontCss}`
                            : resolveOverlayFontId(selected)
                        }
                        onChange={(e) => {
                          const v = e.target.value;
                          if (v.startsWith("sys:")) {
                            const family = v.slice(4);
                            updateSelected({
                              fontFamily: "custom",
                              customFontCss: family,
                            });
                            return;
                          }
                          updateSelected({
                            fontFamily: v as OverlayFontId,
                            customFontCss: undefined,
                            customFontBase64: undefined,
                          });
                        }}
                      >
                        <optgroup label="PDF standard">
                          {OVERLAY_FONTS.map((font) => (
                            <option key={font.id} value={font.id}>
                              {font.label}
                            </option>
                          ))}
                        </optgroup>
                        {desktopMode && systemFonts.length > 0 ? (
                          <optgroup label="System fonts (preview)">
                            {systemFonts.map((font) => (
                              <option key={font} value={`sys:${font}`}>
                                {font}
                              </option>
                            ))}
                          </optgroup>
                        ) : null}
                      </select>
                      {desktopMode ? (
                        <button
                          type="button"
                          className="sg-btn sg-btn-secondary mt-2 h-9 w-full text-xs"
                          onClick={() => {
                            void (async () => {
                              const api = getDesktopApi();
                              if (!api) return;
                              const res = await api.openFont();
                              if (!res.ok || !res.dataBase64 || !res.name) return;
                              const family = `sg-embed-${res.name.replace(/\W+/g, "")}`;
                              // Register for live preview.
                              const existing = document.getElementById(`font-${family}`);
                              if (!existing) {
                                const style = document.createElement("style");
                                style.id = `font-${family}`;
                                style.textContent = `@font-face{font-family:'${family}';src:url(data:font/ttf;base64,${res.dataBase64}) format('truetype');}`;
                                document.head.appendChild(style);
                              }
                              updateSelected({
                                fontFamily: "custom",
                                customFontBase64: res.dataBase64,
                                customFontCss: `'${family}', sans-serif`,
                              });
                            })();
                          }}
                        >
                          Embed font file… (TTF/OTF)
                        </button>
                      ) : null}
                      {desktopMode && selected.customFontBase64 ? (
                        <p className="mt-1 text-xs text-[var(--sg-muted)]">
                          Custom font will be embedded into the saved PDF.
                        </p>
                      ) : null}
                    </div>
                    <div>
                      <label className="sg-label">Style</label>
                      <div className="mt-1 flex flex-nowrap items-center gap-1">
                        <FormatToggle
                          label="B"
                          title="Bold"
                          active={!!selected.bold}
                          className="font-bold"
                          onClick={() => updateSelected({ bold: !selected.bold })}
                        />
                        <FormatToggle
                          label="I"
                          title="Italic"
                          active={!!selected.italic}
                          className="italic"
                          onClick={() => updateSelected({ italic: !selected.italic })}
                        />
                        <FormatToggle
                          label="U"
                          title="Underline"
                          active={!!selected.underline}
                          className="underline"
                          onClick={() => updateSelected({ underline: !selected.underline })}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="sg-label" htmlFor="overlay-size">
                        Text size
                      </label>
                      <div className="mt-1 flex gap-2">
                        <select
                          id="overlay-size"
                          className="sg-input"
                          value={selected.fontSize}
                          onChange={(e) =>
                            updateSelected({ fontSize: Number.parseInt(e.target.value, 10) })
                          }
                        >
                          {FONT_SIZES.map((size) => (
                            <option key={size} value={size}>
                              {size} pt
                            </option>
                          ))}
                          {!FONT_SIZES.includes(selected.fontSize) ? (
                            <option value={selected.fontSize}>{selected.fontSize} pt</option>
                          ) : null}
                        </select>
                        <input
                          id="overlay-size-custom"
                          type="number"
                          min={2}
                          max={200}
                          step={1}
                          className="sg-input w-24"
                          value={selected.fontSize}
                          aria-label="Custom text size in points"
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw === "") return;
                            const n = Number.parseInt(raw, 10);
                            if (!Number.isFinite(n)) return;
                            updateSelected({
                              fontSize: Math.min(200, Math.max(2, n)),
                            });
                          }}
                        />
                      </div>
                    </div>
                    <div>
                      <label className="sg-label">Font color</label>
                      <div className="mt-1 flex flex-nowrap items-center gap-1 overflow-x-auto pb-0.5">
                        {COLORS.map((color) => (
                          <button
                            key={color}
                            type="button"
                            aria-label={`Color ${color}`}
                            onClick={() => updateSelected({ color })}
                            className={`h-6 w-6 shrink-0 rounded-full border ${
                              selected.color === color
                                ? "ring-1 ring-[var(--sg-accent)] ring-offset-1"
                                : "border-[var(--sg-line)]"
                            }`}
                            style={{ background: color }}
                          />
                        ))}
                        <input
                          type="color"
                          value={selected.color}
                          onChange={(e) => updateSelected({ color: e.target.value })}
                          className="h-6 w-7 shrink-0 cursor-pointer rounded border border-[var(--sg-line)] bg-transparent p-0"
                          aria-label="Custom font color"
                        />
                      </div>
                    </div>
                    <div>
                      <label className="sg-label">Border</label>
                      <div className="mt-1 flex flex-nowrap items-center gap-1 overflow-x-auto pb-0.5">
                        {BORDER_WIDTHS.map((opt) => (
                          <button
                            key={opt.label}
                            type="button"
                            onClick={() => updateSelected({ borderWidth: opt.value })}
                            className={`h-6 shrink-0 rounded-md px-1.5 text-[10px] font-semibold leading-none ${
                              (selected.borderWidth ?? 0) === opt.value
                                ? "bg-[var(--sg-accent)] text-white"
                                : "border border-[var(--sg-line)] bg-white/70 text-[var(--sg-ink)]"
                            }`}
                          >
                            {opt.label}
                          </button>
                        ))}
                        {(selected.borderWidth ?? 0) > 0
                          ? BORDER_COLORS.map((color) => (
                              <button
                                key={color}
                                type="button"
                                aria-label={`Border color ${color}`}
                                onClick={() => updateSelected({ borderColor: color })}
                                className={`h-6 w-6 shrink-0 rounded-full border ${
                                  (selected.borderColor || "#102033") === color
                                    ? "ring-1 ring-[var(--sg-accent)] ring-offset-1"
                                    : "border-[var(--sg-line)]"
                                }`}
                                style={{ background: color }}
                              />
                            ))
                          : null}
                        {(selected.borderWidth ?? 0) > 0 ? (
                          <input
                            type="color"
                            value={selected.borderColor || "#102033"}
                            onChange={(e) => updateSelected({ borderColor: e.target.value })}
                            className="h-6 w-7 shrink-0 cursor-pointer rounded border border-[var(--sg-line)] bg-transparent p-0"
                            aria-label="Custom border color"
                          />
                        ) : null}
                      </div>
                    </div>
                    <div>
                      <label className="sg-label">Background</label>
                      <div className="mt-1 flex flex-nowrap items-center gap-1 overflow-x-auto pb-0.5">
                        <button
                          type="button"
                          onClick={() => updateSelected({ backgroundColor: undefined })}
                          className={`h-6 w-6 shrink-0 rounded-full border ${
                            !selected.backgroundColor
                              ? "ring-1 ring-[var(--sg-accent)] ring-offset-1"
                              : "border-[var(--sg-line)]"
                          }`}
                          style={{
                            background:
                              "repeating-conic-gradient(#ddd 0% 25%, #fff 0% 50%) 50% / 8px 8px",
                          }}
                          aria-label="No background"
                          title="None"
                        />
                        {BG_COLORS.map((color) => (
                          <button
                            key={color}
                            type="button"
                            aria-label={`Background ${color}`}
                            onClick={() => updateSelected({ backgroundColor: color })}
                            className={`h-6 w-6 shrink-0 rounded-full border ${
                              selected.backgroundColor === color
                                ? "ring-1 ring-[var(--sg-accent)] ring-offset-1"
                                : "border-[var(--sg-line)]"
                            }`}
                            style={{ background: color }}
                          />
                        ))}
                        <input
                          type="color"
                          value={selected.backgroundColor || "#ffffff"}
                          onChange={(e) =>
                            updateSelected({ backgroundColor: e.target.value })
                          }
                          className="h-6 w-7 shrink-0 cursor-pointer rounded border border-[var(--sg-line)] bg-transparent p-0"
                          aria-label="Custom background color"
                          title="Pick background color"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      className="sg-btn sg-btn-secondary h-10 w-full"
                      onClick={() => deleteOverlay(selected.id)}
                    >
                      Delete text
                    </button>
                  </>
                )}

                <div className="sg-divider" />

                <ImageAssetLibrary
                  kind="signature"
                  title="Signatures"
                  disabled={saving || !file}
                  onSelect={(asset) => void placeImageAsset("signature", asset)}
                />

                <ImageAssetLibrary
                  kind="stamp"
                  title="Company stamp"
                  disabled={saving || !file}
                  onSelect={(asset) => void placeImageAsset("stamp", asset)}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function FormatToggle({
  label,
  title,
  active,
  className,
  onClick,
}: {
  label: string;
  title: string;
  active: boolean;
  className?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-xs ${className ?? ""} ${
        active
          ? "bg-[var(--sg-accent)] text-white"
          : "border border-[var(--sg-line)] bg-white/70 text-[var(--sg-ink)]"
      }`}
    >
      {label}
    </button>
  );
}

function PageCountProbe({
  file,
  onCount,
}: {
  file: File;
  onCount: (n: number) => void;
}) {
  const onCountRef = useRef(onCount);
  onCountRef.current = onCount;

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const { PDFDocument } = await import("pdf-lib");
        const bytes = new Uint8Array(await file.arrayBuffer());
        const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
        if (!cancelled) onCountRef.current(doc.getPageCount());
      } catch {
        if (!cancelled) onCountRef.current(1);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [file]);

  return null;
}
