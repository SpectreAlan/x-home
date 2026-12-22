import type { Metadata, Viewport } from "next";
import "./globals.css";
import { ConfirmProvider } from "@/components/providers/ConfirmProvider";
import { I18nProvider } from "@/components/providers/I18nProvider";
import { ThemeProvider } from "@/components/providers/ThemeProvider";
import { ToastProvider } from "@/components/providers/ToastProvider";
import { VaultDataProvider } from "@/components/providers/VaultDataProvider";
import { VaultProvider } from "@/components/providers/VaultProvider";
import { AntiDebugGuard } from "@/components/security/AntiDebugGuard";

export const metadata: Metadata = {
  title: "xHome — 个人加密工作空间",
  description: "iOS 风格加密便签、网站密码保险库与加密文件备份个人主页",
  manifest: "/manifest.json",
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "xHome",
  },
  icons: {
    icon: "/icon.svg",
    apple: "/icon.svg",
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#F2F2F7" },
    { media: "(prefers-color-scheme: dark)", color: "#000000" },
  ],
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <body className="antialiased selection:bg-[#007AFF]/20">
        <AntiDebugGuard />
        <ThemeProvider>
          <I18nProvider>
            <ToastProvider>
              <ConfirmProvider>
                <VaultProvider>
                  <VaultDataProvider>{children}</VaultDataProvider>
                </VaultProvider>
              </ConfirmProvider>
            </ToastProvider>
          </I18nProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
