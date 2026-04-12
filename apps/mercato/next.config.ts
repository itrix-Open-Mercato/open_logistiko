import type { NextConfig } from "next";
import path from "node:path";

const nextConfig: NextConfig = {
  distDir: '.mercato/next',
  experimental: {
    serverMinification: false,
    turbopackMinify: false,
  },
  turbopack: {
    // Monorepo root is two levels up from apps/mercato
    root: path.resolve(process.cwd(), "../.."),
    // Allow .js imports to resolve to .ts files (generated entity-fields-registry uses .js extensions)
    resolveExtensions: ['.tsx', '.ts', '.jsx', '.js', '.json'],
  },
  // Externalize packages that are only used in CLI context, not Next.js
  serverExternalPackages: [
    'esbuild',
    '@esbuild/darwin-arm64',
    '@open-mercato/cli',
    '@mistralai/mistralai',
  ],
}

export default nextConfig
