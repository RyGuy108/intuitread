import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  agentRules: false,
  output: "standalone",
  poweredByHeader: false,
  headers: async () => [
    {
      source: "/:path*",
      headers: [
        // No other website can show the app inside itself and catch clicks on it, and no text that
        // the app shows can load a picture from one, which would tell it what is being read.
        {
          key: "Content-Security-Policy",
          value: "frame-ancestors 'none'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'",
        },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
      ],
    },
  ],
  turbopack: {
    root: process.cwd(),
  },
};

export default nextConfig;
