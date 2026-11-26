import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Packaged Electron app runs this standalone Node server (see electron/main.cjs).
  output: "standalone",
  // @imgly/background-removal + onnxruntime-web are browser-only (lazy-loaded on upload).
  transpilePackages: ["@imgly/background-removal"],
};

export default nextConfig;
