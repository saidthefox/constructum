import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // This application does not use next/image or the /_next/image optimizer. Keeping image
  // optimization explicitly disabled prevents Next's optional Sharp/libvips payload from becoming
  // a hidden runtime feature after the reviewed packages are removed from the release image.
  images: { unoptimized: true },
  // Release preparation supplies the exact source commit. Keeping the default deterministic also
  // makes ordinary local builds stable, but seal-release.sh accepts only the commit-bound form.
  generateBuildId: async () => {
    const configured = process.env.SYSTEMA_BUILD_ID
    if (configured === undefined) return "development"
    if (!/^[0-9a-f]{40}$/.test(configured)) {
      throw new Error("SYSTEMA_BUILD_ID must be one lowercase Git SHA-1")
    }
    return configured
  },
  // The retained-ruleset resolver executes integrity-checked TypeScript source at runtime.
  // Keep its TS loader in node_modules; Turbopack must not ingest tsx's native esbuild binary.
  serverExternalPackages: ["tsx"],
  async redirects() {
    return [
      // 308 permanent redirect — /proposal-types is the pre-rewrite legacy route
      {
        source: "/proposal-types",
        destination: "/contribute",
        permanent: true,
      },
    ]
  },
}

export default nextConfig;
