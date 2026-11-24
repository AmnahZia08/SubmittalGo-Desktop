import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // @imgly/background-removal + onnxruntime-web are browser-only (lazy-loaded on upload).
  transpilePackages: ["@imgly/background-removal"],
};

export default nextConfig;
