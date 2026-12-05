import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  turbopack: {
    root: path.resolve(__dirname),
  },
  devIndicators: {
    position: "bottom-right",
  },
  // Node-only packages the worker uses. Kept out of the serverless bundle so the hosted build
  // does not trace Chromium or the IMAP/SMTP stacks; the routes that need them are worker-only.
  serverExternalPackages: ["puppeteer", "imapflow", "nodemailer", "googleapis"],
  // Type-checking happens before a push (`npx tsc --noEmit -p tsconfig.check.json`), not inside
  // the build: the in-build checker needs more than Node's default 2 GB heap for this codebase and
  // died with an out-of-memory abort on both the Mac and a Hobby-size build machine.
  typescript: { ignoreBuildErrors: true },
  // Never ship these into a serverless function, whatever a dynamic fs call makes the tracer think.
  outputFileTracingExcludes: {
    "*": [
      "./node_modules/puppeteer/**", "./node_modules/@puppeteer/**", "./node_modules/typescript/**",
      "./public/banners/**", "./_assets/**", "./_sites/**", "./_data/**", "./scratchpad/**",
      "./tests/**", "./docs/**", "./.cache/**", "./supabase/**", "./scripts/**",
    ],
  },
};

export default nextConfig;
