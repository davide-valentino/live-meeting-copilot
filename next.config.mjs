/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // @opencode/client is ESM-only and pulls in Node service discovery; keep
    // it external so Next does not try to bundle its child-process code.
    // better-sqlite3 is a native addon and must be required from node_modules.
    serverComponentsExternalPackages: ["@opencode/client", "better-sqlite3"],
  },
};

export default nextConfig;
