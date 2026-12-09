"use client";

import {
  Document,
  Font,
  Image as PdfImage,
  Page,
  Path,
  StyleSheet,
  Svg,
  Text,
  View,
  pdf,
} from "@react-pdf/renderer";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { isPdfFile } from "../companyDocuments";
import { getFile } from "../fileStore";
import { PdfPageAppender } from "./appendPdfPages";
import { asPdfFile } from "./pdfFiles";
import { getPdfBytes } from "./pdfBytes";
import type { PreviewPageTargetSnapshot } from "./previewOverlayLayer";

/** Stored-file id of the optional user-uploaded document index PDF. */
const CUSTOM_INDEX_STORE_ID = "sm-custom-index";

export type ProjectDetailRow = {
  label: string;
  value: string;
};

export type AttachmentRow = {
  id: string;
  name: string;
  status: "attached" | "na";
  storedFileName?: string;
  storedFileType?: string;
  storedFileSize?: number;
  storedFileLastModified?: number;
  /** When true, the generated title page for this attachment is omitted. */
  hideHeading?: boolean;
  /** Optional note shown in the auto-generated Document Index remarks column. */
  remarks?: string;
};

const NOTO_SANS_FAMILY = "NotoSans";

const colors = {
  ink: "#102033",
  muted: "#5b6b7c",
  line: "#d7e0ea",
  soft: "#f4f7fa",
  softAlt: "#eef3f7",
  accent: "#06373A",
  accentSoft: "#e6efef",
  white: "#ffffff",
};

let fontsRegisteredPromise: Promise<void> | null = null;

function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const chunk = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...chunk);
  }
  return btoa(binary);
}

async function ensurePdfFonts() {
  if (!fontsRegisteredPromise) {
    fontsRegisteredPromise = (async () => {
      const res = await fetch("/fonts/NotoSans-Regular.ttf");
      if (!res.ok) {
        throw new Error(`Failed to download Noto Sans font (${res.status})`);
      }
      const bytes = new Uint8Array(await res.arrayBuffer());
      const b64 = uint8ArrayToBase64(bytes);

      Font.register({
        family: NOTO_SANS_FAMILY,
        src: `data:font/ttf;base64,${b64}`,
      });
    })();
  }

  await fontsRegisteredPromise;
}

function createPdfStyles() {
  return StyleSheet.create({
    page: {
      paddingTop: 40,
      paddingBottom: 52,
      paddingHorizontal: 42,
      fontSize: 10.5,
      fontFamily: "Helvetica",
      color: colors.ink,
      backgroundColor: colors.white,
    },
    pageBorder: {
      position: "absolute",
      top: 18,
      left: 18,
      right: 18,
      bottom: 18,
      borderWidth: 1,
      borderColor: colors.ink,
      borderRadius: 2,
    },
    topRule: {
      height: 4,
      backgroundColor: colors.accent,
      marginBottom: 22,
      borderRadius: 2,
    },
    brandHeader: {
      flexDirection: "row",
      justifyContent: "space-between",
      alignItems: "center",
      marginBottom: 28,
      paddingBottom: 18,
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
    },
    brandCopy: {
      flexGrow: 1,
      paddingRight: 18,
    },
    eyebrow: {
      fontSize: 9,
      letterSpacing: 1.4,
      color: colors.accent,
      fontFamily: "Helvetica-Bold",
      marginBottom: 6,
      textTransform: "uppercase",
    },
    docTitle: {
      fontSize: 22,
      fontFamily: "Helvetica-Bold",
      color: colors.ink,
      letterSpacing: -0.3,
      lineHeight: 1.2,
    },
    docSubtitle: {
      marginTop: 6,
      fontSize: 10,
      color: colors.muted,
      lineHeight: 1.4,
    },
    logoFrame: {
      width: 140,
      height: 64,
      justifyContent: "center",
      alignItems: "flex-end",
    },
    logo: {
      width: 140,
      height: 64,
      objectFit: "contain",
    },
    sectionLabel: {
      fontSize: 9,
      letterSpacing: 1.2,
      color: colors.accent,
      fontFamily: "Helvetica-Bold",
      textTransform: "uppercase",
      marginBottom: 10,
    },
    table: {
      borderWidth: 1,
      borderColor: colors.line,
      borderRadius: 8,
      overflow: "hidden",
    },
    detailsHeader: {
      flexDirection: "row",
      backgroundColor: colors.accent,
    },
    detailsHeaderCell: {
      paddingVertical: 9,
      paddingHorizontal: 12,
      color: colors.white,
      fontSize: 9,
      letterSpacing: 0.6,
      fontFamily: "Helvetica-Bold",
      textTransform: "uppercase",
    },
    row: {
      flexDirection: "row",
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
      minHeight: 28,
    },
    rowAlt: {
      backgroundColor: colors.soft,
    },
    cellKey: {
      width: "34%",
      paddingVertical: 9,
      paddingHorizontal: 12,
      backgroundColor: colors.accentSoft,
      borderRightWidth: 1,
      borderRightColor: colors.line,
      fontFamily: "Helvetica-Bold",
      fontSize: 10,
      color: colors.ink,
    },
    cellValue: {
      width: "66%",
      paddingVertical: 9,
      paddingHorizontal: 12,
      fontSize: 10.5,
      color: colors.ink,
      lineHeight: 1.35,
    },
    indexTitleBlock: {
      marginBottom: 16,
    },
    indexHeader: {
      flexDirection: "row",
      backgroundColor: colors.accent,
      alignItems: "center",
    },
    indexHeaderCell: {
      paddingVertical: 9,
      paddingHorizontal: 8,
      color: colors.white,
      fontSize: 8.5,
      letterSpacing: 0.5,
      fontFamily: "Helvetica-Bold",
      textTransform: "uppercase",
    },
    indexRow: {
      flexDirection: "row",
      borderBottomWidth: 1,
      borderBottomColor: colors.line,
      alignItems: "center",
      minHeight: 30,
    },
    indexCell: {
      paddingVertical: 8,
      paddingHorizontal: 8,
      fontSize: 10,
      color: colors.ink,
    },
    indexSno: { width: "10%", textAlign: "center" as const },
    indexDesc: { width: "46%" },
    indexYN: { width: "7%", textAlign: "center" as const },
    indexMark: {
      width: "7%",
      alignItems: "center",
      justifyContent: "center",
      paddingVertical: 8,
    },
    indexRemarks: { width: "23%" },
    emptyIndex: {
      paddingVertical: 16,
      paddingHorizontal: 12,
      color: colors.muted,
      fontSize: 10,
    },
    headingPageTitle: {
      fontSize: 24,
      fontFamily: "Helvetica-Bold",
      color: colors.ink,
      marginTop: 36,
      letterSpacing: -0.2,
    },
    headingRule: {
      marginTop: 14,
      width: 56,
      height: 3,
      backgroundColor: colors.accent,
      borderRadius: 2,
    },
    naPageBody: {
      position: "absolute",
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      justifyContent: "center",
      alignItems: "center",
    },
    naPageText: {
      fontSize: 16,
      fontFamily: "Helvetica",
      color: colors.ink,
      textAlign: "center",
    },
  });
}

let logoDataUrlPromise: Promise<string | null> | null = null;

async function fetchLogoDataUrl(): Promise<string | null> {
  if (!logoDataUrlPromise) {
    logoDataUrlPromise = loadLogoDataUrl();
  }
  return logoDataUrlPromise;
}

async function loadLogoDataUrl(): Promise<string | null> {
  // Prefer JPEG/PNG — react-pdf does not reliably render WebP.
  const candidates = ["/assets/logo.jpg", "/assets/logo.png", "/assets/logo.webp"];

  for (const url of candidates) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const blob = await res.blob();
      if (!blob.size) continue;
      return await blobToDataUrl(blob);
    } catch {
      // try next candidate
    }
  }
  return null;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function PageBorder({ styles }: { styles: ReturnType<typeof createPdfStyles> }) {
  return <View style={styles.pageBorder} fixed />;
}

function StatusMark({
  active,
  styles,
}: {
  active: boolean;
  styles: ReturnType<typeof createPdfStyles>;
}) {
  return (
    <View style={styles.indexMark}>
      {active ? (
        <Svg width={11} height={11} viewBox="0 0 12 12">
          <Path
            d="M2.1 6.2 L4.9 9.1 L10 3"
            stroke={colors.accent}
            strokeWidth={1.8}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </Svg>
      ) : null}
    </View>
  );
}

/**
 * Invisible fixed element that reports which logical page (cover, index,
 * heading:<id>, na:<id>) each rendered PDF page belongs to — including overflow
 * pages when a long index or cover wraps onto more than one page.
 */
function PageMarker({
  pageKey,
  onPage,
}: {
  pageKey: string;
  onPage?: (pageNumber: number, pageKey: string) => void;
}) {
  if (!onPage) return null;
  return (
    <View
      fixed
      render={({ pageNumber }: { pageNumber: number }) => {
        onPage(pageNumber, pageKey);
        return null;
      }}
    />
  );
}

function BaseSubmittalDoc({
  logoDataUrl,
  projectDetails,
  attachments,
  styles,
  includeGeneratedIndex,
  onPage,
}: {
  logoDataUrl: string | null;
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  styles: ReturnType<typeof createPdfStyles>;
  /** When false, the auto Document Index page is omitted (caller supplies a custom index PDF). */
  includeGeneratedIndex: boolean;
  onPage?: (pageNumber: number, pageKey: string) => void;
}) {
  const details: Array<[string, string]> = (() => {
    const rows = projectDetails
      .map((r) => [r.label.trim(), r.value.trim()] as [string, string])
      .filter(([k, v]) => k.length > 0 || v.length > 0);
    if (rows.length === 0) {
      return [["—", "No project details entered."]];
    }
    return rows.map(([k, v]) => [k || "—", v || "—"] as [string, string]);
  })();

  return (
    <Document>
      {/* Cover / project details */}
      <Page size="A4" style={styles.page}>
        <PageBorder styles={styles} />
        <PageMarker pageKey="cover" onPage={onPage} />

        <View style={styles.brandHeader}>
          <View style={styles.brandCopy}>
            <Text style={styles.docTitle}>Material Submittal Checklist</Text>
          </View>
          {logoDataUrl ? (
            <View style={styles.logoFrame}>
              <PdfImage style={styles.logo} src={logoDataUrl} />
            </View>
          ) : null}
        </View>

        <Text style={styles.sectionLabel}>Project details</Text>
        <View style={styles.table}>
          {details.map(([k, v], idx) => {
            const isLast = idx === details.length - 1;
            return (
              <View
                key={`${idx}-${k}`}
                style={[styles.row, isLast ? { borderBottomWidth: 0 } : {}]}
              >
                <Text style={styles.cellKey}>{k}</Text>
                <Text style={styles.cellValue}>{v || "—"}</Text>
              </View>
            );
          })}
        </View>
      </Page>

      {/* Document index (skipped when a custom index PDF is supplied) */}
      {includeGeneratedIndex ? (
        <Page size="A4" style={styles.page}>
          <PageBorder styles={styles} />
          <PageMarker pageKey="index" onPage={onPage} />

          <View style={styles.indexTitleBlock}>
            <Text style={styles.docTitle}>Document Index</Text>
            <Text style={styles.docSubtitle}>
              Checklist of documents included in this submittal package.
            </Text>
          </View>

          <View style={styles.table}>
            <View style={styles.indexHeader}>
              <Text style={[styles.indexHeaderCell, styles.indexSno]}>No.</Text>
              <Text style={[styles.indexHeaderCell, styles.indexDesc]}>Description</Text>
              <Text style={[styles.indexHeaderCell, styles.indexYN]}>Yes</Text>
              <Text style={[styles.indexHeaderCell, styles.indexYN]}>No</Text>
              <Text style={[styles.indexHeaderCell, styles.indexYN]}>N/A</Text>
              <Text style={[styles.indexHeaderCell, styles.indexRemarks]}>Remarks</Text>
            </View>

            {attachments.length === 0 ? (
              <View style={[styles.indexRow, { borderBottomWidth: 0 }]}>
                <Text style={styles.emptyIndex}>No attachments added.</Text>
              </View>
            ) : (
              attachments.map((a, i) => {
                const yes = a.status === "attached";
                const na = a.status === "na";
                const no = !yes && !na;
                const alt = i % 2 === 1;
                return (
                  <View
                    key={a.id}
                    style={[
                      styles.indexRow,
                      alt ? styles.rowAlt : {},
                      i === attachments.length - 1 ? { borderBottomWidth: 0 } : {},
                    ]}
                  >
                    <Text style={[styles.indexCell, styles.indexSno]}>{i + 1}</Text>
                    <Text style={[styles.indexCell, styles.indexDesc]}>{a.name || "—"}</Text>
                    <StatusMark active={yes} styles={styles} />
                    <StatusMark active={no} styles={styles} />
                    <StatusMark active={na} styles={styles} />
                    <Text style={[styles.indexCell, styles.indexRemarks]}>
                      {a.remarks?.trim() ?? ""}
                    </Text>
                  </View>
                );
              })
            )}
          </View>
        </Page>
      ) : null}

      {/* Heading pages for each attachment; NA items get a placeholder page after the heading. */}
      {attachments.flatMap((a) => {
        const pages = [];
        if (!a.hideHeading) {
          pages.push(
            <Page key={`${a.id}-heading`} size="A4" style={styles.page}>
              <PageBorder styles={styles} />
              <PageMarker pageKey={`heading:${a.id}`} onPage={onPage} />
              <Text style={styles.headingPageTitle}>{a.name || "Untitled"}</Text>
              <View style={styles.headingRule} />
            </Page>,
          );
        }
        if (a.status === "na") {
          pages.push(
            <Page key={`${a.id}-na`} size="A4" style={styles.page}>
              <PageBorder styles={styles} />
              <PageMarker pageKey={`na:${a.id}`} onPage={onPage} />
              <View style={styles.naPageBody}>
                <Text style={styles.naPageText}>Not applicable</Text>
              </View>
            </Page>,
          );
        }
        return pages;
      })}
    </Document>
  );
}

/** Stamp final page numbers after all attachments are merged in. */
async function stampPageNumbers(doc: PDFDocument) {
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const total = doc.getPageCount();
  const size = 8.5;
  const color = rgb(91 / 255, 107 / 255, 124 / 255);

  for (let i = 0; i < total; i++) {
    const page = doc.getPage(i);
    const { width } = page.getSize();
    const text = `Page ${i + 1} of ${total}`;
    const textWidth = font.widthOfTextAtSize(text, size);
    page.drawText(text, {
      x: Math.max(24, width - 42 - textWidth),
      y: 22,
      size,
      font,
      color,
    });
  }
}

export type GeneratedSubmittal = {
  bytes: Uint8Array;
  /** One entry per output page: stable role + what the page shows. */
  targets: PreviewPageTargetSnapshot[];
};

function withSubRole(base: string, subIndex: number): string {
  return subIndex === 0 ? base : `${base}:${subIndex + 1}`;
}

export async function generateSubmittalPdf(input: {
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  /** When set, replaces the auto-generated Document Index page. */
  customIndexFile?: File | null;
}): Promise<Uint8Array> {
  return (await generateSubmittalPdfWithTargets(input)).bytes;
}

/**
 * Build the submittal PDF and a page map describing every output page. The page
 * map comes from the same pass that assembles the PDF, so overlay roles can never
 * drift from the real page layout.
 */
export async function generateSubmittalPdfWithTargets({
  projectDetails,
  attachments,
  customIndexFile = null,
}: {
  projectDetails: ProjectDetailRow[];
  attachments: AttachmentRow[];
  /** When set, replaces the auto-generated Document Index page. */
  customIndexFile?: File | null;
}): Promise<GeneratedSubmittal> {
  await ensurePdfFonts();
  const pdfStyles = createPdfStyles();

  const logoDataUrl = await fetchLogoDataUrl();
  const useCustomIndex = Boolean(customIndexFile);
  const appender = new PdfPageAppender();
  const targets: PreviewPageTargetSnapshot[] = [];

  try {
    // 1) Render base pages (cover + optional index + headings) using react-pdf
    const pageKeys = new Map<number, string>();
    const baseBlob = await pdf(
      <BaseSubmittalDoc
        logoDataUrl={logoDataUrl}
        projectDetails={projectDetails}
        attachments={attachments}
        styles={pdfStyles}
        includeGeneratedIndex={!useCustomIndex}
        onPage={(pageNumber, key) => {
          if (!pageKeys.has(pageNumber)) pageKeys.set(pageNumber, key);
        }}
      />,
    ).toBlob();

    const baseBytes = new Uint8Array(await baseBlob.arrayBuffer());
    const baseDoc = await PDFDocument.load(baseBytes, { ignoreEncryption: true });
    const outDoc = await PDFDocument.create();
    const baseCount = baseDoc.getPageCount();

    // Group base pages (0-based) by logical page. Fall back to one page per
    // logical page if the markers did not report every page.
    const groups = new Map<string, number[]>();
    let markersComplete = pageKeys.size === baseCount;
    for (let n = 1; n <= baseCount && markersComplete; n++) {
      const key = pageKeys.get(n);
      if (!key) {
        markersComplete = false;
        break;
      }
      const list = groups.get(key) ?? [];
      list.push(n - 1);
      groups.set(key, list);
    }
    if (!markersComplete) {
      groups.clear();
      const order: string[] = ["cover"];
      if (!useCustomIndex) order.push("index");
      for (const a of attachments) {
        if (!a.hideHeading) order.push(`heading:${a.id}`);
        if (a.status === "na") order.push(`na:${a.id}`);
      }
      order.forEach((key, idx) => {
        if (idx < baseCount) groups.set(key, [idx]);
      });
    }

    async function copyBaseGroup(
      key: string,
      target: (subIndex: number) => PreviewPageTargetSnapshot,
    ) {
      const indices = groups.get(key) ?? [];
      if (indices.length === 0) return;
      const copied = await outDoc.copyPages(baseDoc, indices);
      copied.forEach((page, subIndex) => {
        outDoc.addPage(page);
        targets.push(target(subIndex));
      });
    }

    async function appendFilePages(
      bytes: Uint8Array,
      target: (page: number) => PreviewPageTargetSnapshot,
    ) {
      const before = outDoc.getPageCount();
      await appender.appendPages(outDoc, bytes);
      const added = outDoc.getPageCount() - before;
      for (let page = 1; page <= added; page++) targets.push(target(page));
    }

    // Cover
    await copyBaseGroup("cover", (sub) => ({ role: withSubRole("cover", sub) }));

    // Index: custom PDF pages, or the generated Document Index page(s)
    if (useCustomIndex && customIndexFile && isPdfFile(customIndexFile)) {
      const indexName = customIndexFile.name || "Document index";
      await appendFilePages(
        await getPdfBytes(asPdfFile(customIndexFile)),
        (page) => ({
          role: `att:${CUSTOM_INDEX_STORE_ID}:p${page}`,
          attachment: { fileId: CUSTOM_INDEX_STORE_ID, name: indexName, page },
        }),
      );
    } else if (!useCustomIndex) {
      await copyBaseGroup("index", (sub) => ({ role: withSubRole("auto-index", sub) }));
    }

    // 2) For each attachment: add its heading page, then NA placeholder or attached PDF pages.
    for (let i = 0; i < attachments.length; i++) {
      const a = attachments[i];
      if (!a.hideHeading) {
        await copyBaseGroup(`heading:${a.id}`, (sub) => ({
          role: withSubRole(`heading:${a.id}`, sub),
          sectionId: a.id,
          heading: true,
        }));
      }

      if (a.status === "na") {
        await copyBaseGroup(`na:${a.id}`, (sub) => ({
          role: withSubRole(`na:${a.id}`, sub),
          sectionId: a.id,
        }));
        continue;
      }

      if (a.status !== "attached") continue;

      const file = await getFile(a.id);
      if (!file || !isPdfFile(file)) continue;

      const name = a.name || a.storedFileName || "Attachment";
      await appendFilePages(await getPdfBytes(asPdfFile(file)), (page) => ({
        role: `att:${a.id}:p${page}`,
        attachment: { fileId: a.id, name, page },
        sectionId: a.id,
      }));
    }

    // 3) Number every page using the final total (includes attachment content).
    await stampPageNumbers(outDoc);

    return { bytes: await outDoc.save(), targets };
  } finally {
    await appender.destroy();
  }
}
