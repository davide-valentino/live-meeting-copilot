/** @type {import('next').NextConfig} */
const nextConfig = {
  experimental: {
    // @opencode/client is ESM-only and pulls in Node service discovery; keep
    // it external so Next does not try to bundle its child-process code.
    serverComponentsExternalPackages: ["@opencode/client"],
  },
};

export default nextConfig;
