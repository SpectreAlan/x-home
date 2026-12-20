import type { NextConfig } from "next";
import WebpackObfuscator from "webpack-obfuscator";

const enableObfuscation =
  process.env.NODE_ENV === "production" &&
  process.env.ENABLE_OBFUSCATION !== "false";

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  reactStrictMode: true,
  images: {
    unoptimized: true,
  },
  webpack: (config, { isServer, dev }) => {
    if (!isServer && !dev && enableObfuscation) {
      config.plugins.push(
        new WebpackObfuscator(
          {
            compact: true,
            controlFlowFlattening: true,
            controlFlowFlatteningThreshold: 0.45,
            deadCodeInjection: true,
            deadCodeInjectionThreshold: 0.15,
            debugProtection: false, // Handled cleanly by AntiDebugGuard with configurable toggle
            disableConsoleOutput: true,
            identifierNamesGenerator: "hexadecimal",
            log: false,
            numbersToExpressions: true,
            renameGlobals: false,
            selfDefending: false, // Safer with React/Next chunk loaders
            simplify: true,
            splitStrings: true,
            splitStringsChunkLength: 8,
            stringArray: true,
            stringArrayCallsTransform: true,
            stringArrayEncoding: ["rc4"],
            stringArrayIndexShift: true,
            stringArrayRotate: true,
            stringArrayShuffle: true,
            stringArrayThreshold: 0.75,
            unicodeEscapeSequence: false,
          },
          [
            "static/chunks/webpack-*.js",
            "static/chunks/framework-*.js",
            "static/chunks/main-*.js",
            "static/chunks/main-app-*.js",
            "static/chunks/polyfills-*.js",
            "static/chunks/vendors-*.js",
            "static/chunks/4bd1b696-*.js",
          ]
        )
      );
    }
    return config;
  },
};

export default nextConfig;
