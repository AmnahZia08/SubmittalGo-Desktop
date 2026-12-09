/**
 * The one way a submittal PDF is produced: generate from form data, then apply
 * the saved preview overlay layer. Used by the live preview, Generate and
 * "Open in Custom", so all three always show the same edits.
 */
import { getFile } from "../fileStore";
import {
  generateSubmittalPdfWithTargets,
  type AttachmentRow,
  type ProjectDetailRow,
} from "./generateSubmittalPdf";
import { CUSTOM_INDEX_FILE_ID } from "./pdfEditNav";
import {
  applyStoredOverlayLayerToPdf,
  type PreviewPageTargetSnapshot,
} from "./previewOverlayLayer";

type PageEditTarget = PreviewPageTargetSnapshot;

/**
 * Generate the submittal from form data and apply the saved overlay layer.
 * Pure read: nothing is written to disk while previewing.
 */
export async function buildSubmittalWithEdits(opts: {
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  useCustomIndex: boolean;
  /** Re-encode under 10 MB (Generate). The live preview never compresses. */
  compress?: boolean;
  fileName?: string;
}): Promise<{
  /** Generated PDF without overlay-layer edits (editor input). */
  clean: File;
  /** Generated PDF with overlay-layer edits applied. */
  file: File;
  targets: PageEditTarget[];
  hasLayerEdits: boolean;
  stillOverLimit: boolean;
}> {
  const customIndexFile = opts.useCustomIndex
    ? await getFile(CUSTOM_INDEX_FILE_ID)
    : null;
  const { bytes, targets } = await generateSubmittalPdfWithTargets({
    projectDetails: opts.projectDetails,
    attachments: opts.attachments,
    customIndexFile,
  });
  const buf = bytes.buffer.slice(
    bytes.byteOffset,
    bytes.byteOffset + bytes.byteLength,
  ) as ArrayBuffer;
  const clean = new File([buf], opts.fileName || "submittal-preview.pdf", {
    type: "application/pdf",
    lastModified: Date.now(),
  });
  const applied = await applyStoredOverlayLayerToPdf(clean, targets, {
    compress: opts.compress ?? false,
  });
  const file =
    applied.file === clean
      ? clean
      : new File([applied.file], opts.fileName || "submittal-preview.pdf", {
          type: "application/pdf",
          lastModified: Date.now(),
        });
  return {
    clean,
    file,
    targets,
    hasLayerEdits: applied.hasLayerEdits,
    stillOverLimit: applied.stillOverLimit,
  };
}

