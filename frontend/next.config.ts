import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Export static HTML so the frontend can be served from Render's CDN.
  output: "export",
  images: { unoptimized: true },
};

export default nextConfig;
