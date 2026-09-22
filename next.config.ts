import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@libsql/client", "@simplewebauthn/server"],
};

export default nextConfig;
