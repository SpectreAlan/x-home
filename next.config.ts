import type { NextConfig } from "next";
import WebpackObfuscator from "webpack-obfuscator";

const isProd = process.env.NODE_ENV === "production";
const enableObfuscation =
  isProd && process.env.ENABLE_OBFUSCATION !== "false";

const cspDirectives = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isProd ? "" : " 'unsafe-eval'"}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const nextConfig: NextConfig = {
  productionBrowserSourceMaps: false,
  poweredByHeader: false,
  reactStrictMode: true,
  images: {
    unoptimized: true,
  },
  async headers() {
    const securityHeaders = [
      { key: "Content-Security-Policy", value: cspDirectives },
      { key: "X-Frame-Options", value: "DENY" },
      { key: "X-Content-Type-Options", value: "nosniff" },
      { key: "Referrer-Policy", value: "no-referrer" },
      {
        key: "Permissions-Policy",
        value: "camera=(), microphone=(), geolocation=()",
      },
      { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
    ];

    if (isProd) {
      securityHeaders.push({
        key: "Strict-Transport-Security",
        value: "max-age=31536000; includeSubDomains; preload",
      });
    }

    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  webpack: (config, { isServer, dev }) => {
    if (!isServer && !dev && enableObfuscation) {
      if (
        config.optimization?.splitChunks &&
        typeof config.optimization.splitChunks === "object"
      ) {
        config.optimization.splitChunks.cacheGroups = {
          ...config.optimization.splitChunks.cacheGroups,
          botid: {
            test: /[\\/]node_modules[\\/]botid[\\/]/,
            name: "botid-sdk",
            chunks: "all",
            priority: 40,
            enforce: true,
          },
          lunar: {
            test: /[\\/]node_modules[\\/]lunar-javascript[\\/]/,
            name: "lunar-vendor",
            chunks: "all",
            priority: 35,
            enforce: true,
          },
        };
      }
      config.plugins.push(
        new WebpackObfuscator(
          {
            compact: true,
            controlFlowFlattening: true,
            controlFlowFlatteningThreshold: 0.45,
            deadCodeInjection: true,
            deadCodeInjectionThreshold: 0.15,
            debugProtection: false,
            disableConsoleOutput: true,
            identifierNamesGenerator: "hexadecimal",
            log: false,
            numbersToExpressions: true,
            renameGlobals: false,
            selfDefending: false,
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
            "static/chunks/botid-sdk*.js",
            "static/chunks/lunar-vendor*.js",
            "static/chunks/instrumentation-client*.js",
            "static/chunks/app/instrumentation-client*.js",
          ]
        )
      );
    }
    return config;
  },
};

export default nextConfig;
