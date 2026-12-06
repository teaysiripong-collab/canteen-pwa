import type { NextConfig } from "next";

/**
 * Headers every response carries. The app is never meant to be framed, sniffed or to hand its
 * URLs to other sites, and in production the browser is told to stay on HTTPS.
 */
const securityHeaders = [
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // A self-contained server bundle for the Docker image.
  output: "standalone",
  serverExternalPackages: ["postgres", "exceljs"],
  experimental: {
    // Lets a page answer "you may not see this" with 403/401 instead of a 500 error page.
    authInterrupts: true,
    serverActions: {
      // Price files are uploaded through a server action; the reader itself refuses > 5 MB.
      bodySizeLimit: "6mb",
    },
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
