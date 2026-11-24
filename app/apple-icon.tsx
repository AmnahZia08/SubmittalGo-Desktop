import { ImageResponse } from "next/og";

export const size = { width: 180, height: 180 };
export const contentType = "image/png";

/** Apple touch icon — Submittal Workspace brand mark. */
export default function AppleIcon() {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          borderRadius: 40,
          background: "#06373A",
          color: "#ffffff",
          fontSize: 64,
          fontWeight: 700,
          letterSpacing: "-0.03em",
          fontFamily: "ui-sans-serif, system-ui, sans-serif",
        }}
      >
        SW
      </div>
    ),
    { ...size },
  );
}
