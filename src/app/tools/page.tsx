"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import { motion } from "framer-motion";
import {
  ArrowUpRight,
  Binary,
  KeyRound,
  QrCode,
  RadioTower,
  ScanLine,
  Search,
  Send,
  Settings,
  Sparkles,
  Star,
  Wrench,
  X,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useI18n } from "@/components/providers/I18nProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { PushProviderIcon } from "@/components/ui/PushChannelFields";
import {
  QrTextToolModal,
  type QrToolMode,
} from "@/components/ui/QrTextToolModal";
import { dispatchOpenQuickPush } from "@/components/ui/QuickPushModal";
import type { TranslationKey } from "@/lib/i18n";
import { PUSH_PROVIDER_META } from "@/lib/push/types";

type ToolCategory = "all" | "messaging" | "utility";

interface ToolDefinition {
  id: string;
  category: Exclude<ToolCategory, "all">;
  status: "ready" | "coming_soon";
  titleKey: TranslationKey;
  descKey: TranslationKey;
  icon: typeof Send;
  iconGradient: string;
  iconShadow: string;
  keywords: string[];
}

const TOOL_CATALOG: ToolDefinition[] = [
  {
    id: "custom-push",
    category: "messaging",
    status: "ready",
    titleKey: "tools.customPush.title",
    descKey: "tools.customPush.desc",
    icon: Send,
    iconGradient: "from-[#38BDF8] via-[#0A84FF] to-[#5856D6]",
    iconShadow: "shadow-blue-500/30",
    keywords: [
      "push",
      "message",
      "pushdeer",
      "bark",
      "ntfy",
      "telegram",
      "email",
      "消息",
      "推送",
      "通知",
      "发送",
    ],
  },
  {
    id: "qr-text",
    category: "utility",
    status: "ready",
    titleKey: "tools.qrText.title",
    descKey: "tools.qrText.desc",
    icon: QrCode,
    iconGradient: "from-[#BF5AF2] via-[#AF52DE] to-[#5856D6]",
    iconShadow: "shadow-purple-500/30",
    keywords: [
      "qr",
      "qrcode",
      "scan",
      "decode",
      "encode",
      "text",
      "二维码",
      "扫码",
      "识别",
      "文本",
      "互转",
      "离线",
    ],
  },
  {
    id: "password-forge",
    category: "utility",
    status: "coming_soon",
    titleKey: "tools.upcoming.passwordTitle",
    descKey: "tools.upcoming.passwordDesc",
    icon: KeyRound,
    iconGradient: "from-[#FF9F0A] via-[#FF9500] to-[#FF5E00]",
    iconShadow: "shadow-orange-500/20",
    keywords: ["password", "secret", "key", "密码", "密钥", "随机"],
  },
  {
    id: "codec-hash",
    category: "utility",
    status: "coming_soon",
    titleKey: "tools.upcoming.codecTitle",
    descKey: "tools.upcoming.codecDesc",
    icon: Binary,
    iconGradient: "from-[#34C759] via-[#00B8B0] to-[#007F79]",
    iconShadow: "shadow-teal-500/20",
    keywords: ["base64", "json", "hash", "sha256", "编码", "解码", "哈希"],
  },
];

const CATEGORY_TABS: Array<{ id: ToolCategory; labelKey: TranslationKey }> = [
  { id: "all", labelKey: "tools.category.all" },
  { id: "messaging", labelKey: "tools.category.messaging" },
  { id: "utility", labelKey: "tools.category.utility" },
];

export default function ToolsPage() {
  const { user } = useVault();
  const { t } = useI18n();

  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<ToolCategory>("all");
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrModalMode, setQrModalMode] = useState<QrToolMode>("encode");

  const openQrTool = (mode: QrToolMode = "encode") => {
    setQrModalMode(mode);
    setQrModalOpen(true);
  };

  const channels = useMemo(() => {
    const list = user?.pushChannels ?? [];
    return [...list].sort((a, b) => Number(b.isDefault) - Number(a.isDefault));
  }, [user?.pushChannels]);

  const filteredTools = useMemo(() => {
    const q = query.trim().toLowerCase();
    return TOOL_CATALOG.filter((tool) => {
      if (category !== "all" && tool.category !== category) return false;
      if (!q) return true;
      const title = t(tool.titleKey).toLowerCase();
      const desc = t(tool.descKey).toLowerCase();
      return (
        title.includes(q) ||
        desc.includes(q) ||
        tool.keywords.some((kw) => kw.includes(q))
      );
    });
  }, [category, query, t]);

  const readyTools = filteredTools.filter((item) => item.status === "ready");
  const upcomingTools = filteredTools.filter(
    (item) => item.status === "coming_soon"
  );
  const totalReadyCount = TOOL_CATALOG.filter(
    (item) => item.status === "ready"
  ).length;

  return (
    <AppShell>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[15px] bg-gradient-to-br from-[#BF5AF2] via-[#AF52DE] to-[#5856D6] text-white shadow-md shadow-purple-500/25">
              <Wrench className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-[22px] font-bold tracking-tight sm:text-[26px]">
                {t("tools.title")}
              </h1>
              <p className="text-xs text-[var(--ios-subtext)] sm:text-sm">
                {t("tools.subtitle")}
              </p>
            </div>
          </div>

          {/* Live status summary pills */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[#34C759]/12 px-3 py-1 text-xs font-semibold text-[#248A3D] dark:text-[#30D158]">
              <Sparkles className="h-3.5 w-3.5" />
              {t("tools.readyCount", { count: totalReadyCount })}
            </span>
            <Link
              href="/settings"
              className="inline-flex items-center gap-1.5 rounded-full bg-zinc-500/10 px-3 py-1 text-xs font-medium text-[var(--ios-subtext)] transition hover:bg-zinc-500/16 hover:text-[var(--ios-text)]"
            >
              <Settings className="h-3.5 w-3.5" />
              {t("tools.channelCount", { count: channels.length })}
            </Link>
          </div>
        </div>

        {/* Search & Category Filter Bar */}
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="relative flex-1 sm:max-w-sm">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("tools.searchPlaceholder")}
              className="ios-input w-full rounded-2xl py-3 pl-10 pr-9 text-sm"
            />
            {query && (
              <button
                type="button"
                aria-label={t("common.clearSearch")}
                onClick={() => setQuery("")}
                className="absolute right-2.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full bg-zinc-500/15 text-[var(--ios-subtext)] transition hover:bg-zinc-500/25 hover:text-[var(--ios-text)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            {CATEGORY_TABS.map((tab) => {
              const active = category === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setCategory(tab.id)}
                  className={`shrink-0 rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
                    active
                      ? "bg-[var(--ios-tint)] text-white shadow-sm shadow-blue-500/25"
                      : "bg-zinc-500/10 text-[var(--ios-subtext)] hover:bg-zinc-500/16 hover:text-[var(--ios-text)]"
                  }`}
                >
                  {t(tab.labelKey)}
                </button>
              );
            })}
          </div>
        </div>

        {/* Empty search state */}
        {filteredTools.length === 0 && (
          <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
            <Wrench className="mb-3 h-8 w-8 text-[var(--ios-subtext)]/50" />
            <p className="text-sm font-semibold">{t("tools.emptyTitle")}</p>
            <p className="mt-1 text-xs text-[var(--ios-subtext)]">
              {t("tools.emptyDesc")}
            </p>
          </div>
        )}

        {/* Active / Ready Tools Section */}
        {readyTools.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
                {t("tools.sectionReady")}
              </h2>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {readyTools.map((tool) => {
                const Icon = tool.icon;
                const isCustomPush = tool.id === "custom-push";
                const isQrText = tool.id === "qr-text";
                const handleOpen = () => {
                  if (isCustomPush) {
                    dispatchOpenQuickPush();
                  } else if (isQrText) {
                    openQrTool("encode");
                  }
                };
                return (
                  <motion.div
                    key={tool.id}
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    className="ios-card group relative flex flex-col justify-between overflow-hidden rounded-[22px] p-5 transition hover:shadow-lg"
                  >
                    {/* Subtle ambient radial gradient highlight */}
                    <div
                      aria-hidden="true"
                      className={`pointer-events-none absolute -right-12 -top-12 h-36 w-36 rounded-full bg-gradient-to-br to-transparent blur-2xl transition duration-300 group-hover:scale-125 ${
                        isQrText
                          ? "from-[#BF5AF2]/18 via-[#5856D6]/10"
                          : "from-[#38BDF8]/18 via-[#0A84FF]/10"
                      }`}
                    />

                    <div className="relative flex items-start justify-between gap-4">
                      <div className="flex items-start gap-3.5">
                        <div
                          className={`flex h-12 w-12 shrink-0 items-center justify-center rounded-[16px] bg-gradient-to-br text-white shadow-md ${tool.iconGradient} ${tool.iconShadow}`}
                        >
                          <Icon className="h-5 w-5" strokeWidth={2.2} />
                        </div>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="text-[16px] font-bold tracking-tight">
                              {t(tool.titleKey)}
                            </h3>
                            <span className="rounded-full bg-[#34C759]/14 px-2 py-0.5 text-[10px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                              {t("tools.badgeReady")}
                            </span>
                          </div>
                          <p className="mt-1 text-xs leading-relaxed text-[var(--ios-subtext)]">
                            {t(tool.descKey)}
                          </p>
                        </div>
                      </div>

                      <button
                        type="button"
                        onClick={handleOpen}
                        className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--ios-tint)] px-3.5 py-2 text-xs font-semibold text-white shadow-sm shadow-blue-500/25 transition hover:brightness-105 active:scale-95"
                      >
                        <span>
                          {isCustomPush
                            ? t("tools.customPush.openBtn")
                            : t("tools.qrText.openBtn")}
                        </span>
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    {/* Quick-launch bound push channels strip */}
                    {isCustomPush && (
                      <div className="relative mt-4 border-t border-[var(--ios-border)] pt-3.5">
                        <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-[var(--ios-subtext)]">
                          <span>{t("tools.customPush.quickChannelsTitle")}</span>
                          <Link
                            href="/settings"
                            className="text-[var(--ios-tint)] hover:underline"
                          >
                            {t("tools.customPush.manageChannels")}
                          </Link>
                        </div>

                        {channels.length === 0 ? (
                          <div className="flex items-center justify-between gap-2 rounded-xl bg-zinc-500/6 px-3 py-2 text-xs text-[var(--ios-subtext)]">
                            <span>{t("quickPush.noChannelsTitle")}</span>
                            <Link
                              href="/settings"
                              className="shrink-0 font-semibold text-[var(--ios-tint)] hover:underline"
                            >
                              {t("quickPush.goBindChannel")}
                            </Link>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {channels.map((ch) => {
                              const meta = PUSH_PROVIDER_META[ch.type];
                              return (
                                <button
                                  key={ch.id}
                                  type="button"
                                  onClick={() => dispatchOpenQuickPush(ch.id)}
                                  className="inline-flex max-w-full items-center gap-1.5 rounded-xl border border-[var(--ios-border)] bg-zinc-500/5 px-2.5 py-1.5 text-xs font-medium transition hover:border-[var(--ios-tint)]/50 hover:bg-[var(--ios-tint)]/8 active:scale-95"
                                >
                                  <span
                                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-md ${meta.accentBg} ${meta.accentText}`}
                                  >
                                    <PushProviderIcon
                                      type={ch.type}
                                      className="h-3 w-3"
                                    />
                                  </span>
                                  <span className="max-w-[140px] truncate">
                                    {ch.label}
                                  </span>
                                  {ch.isDefault && (
                                    <Star className="h-3 w-3 shrink-0 fill-[#FF9500] text-[#FF9500]" />
                                  )}
                                </button>
                              );
                            })}

                            {channels.length > 1 && (
                              <button
                                type="button"
                                onClick={() => dispatchOpenQuickPush("__ALL__")}
                                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ios-tint)]/30 bg-[var(--ios-tint)]/8 px-2.5 py-1.5 text-xs font-semibold text-[var(--ios-tint)] transition hover:bg-[var(--ios-tint)]/15 active:scale-95"
                              >
                                <RadioTower className="h-3.5 w-3.5" />
                                <span>
                                  {t("tools.customPush.sendAllChip", {
                                    count: channels.length,
                                  })}
                                </span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    )}

                    {/* Quick-launch mode chips for QR / Text Converter */}
                    {isQrText && (
                      <div className="relative mt-4 border-t border-[var(--ios-border)] pt-3.5">
                        <div className="mb-2 flex items-center justify-between text-[11px] font-medium text-[var(--ios-subtext)]">
                          <span>{t("tools.qrText.quickModesTitle")}</span>
                          <span className="text-[10px] text-[#34C759]">
                            {t("tools.qrText.offlineBadge")}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => openQrTool("encode")}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ios-border)] bg-zinc-500/5 px-3 py-1.5 text-xs font-medium transition hover:border-[#AF52DE]/50 hover:bg-[#AF52DE]/8 active:scale-95"
                          >
                            <QrCode className="h-3.5 w-3.5 text-[#AF52DE]" />
                            <span>{t("qrTool.tabEncode")}</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openQrTool("decode")}
                            className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--ios-border)] bg-zinc-500/5 px-3 py-1.5 text-xs font-medium transition hover:border-[var(--ios-tint)]/50 hover:bg-[var(--ios-tint)]/8 active:scale-95"
                          >
                            <ScanLine className="h-3.5 w-3.5 text-[#007AFF]" />
                            <span>{t("qrTool.tabDecode")}</span>
                          </button>
                        </div>
                      </div>
                    )}
                  </motion.div>
                );
              })}
            </div>
          </section>
        )}

        {/* Extensible Upcoming Mini-Tools Preview Grid */}
        {upcomingTools.length > 0 && (
          <section className="space-y-3">
            <h2 className="text-xs font-semibold uppercase tracking-wider text-[var(--ios-subtext)]">
              {t("tools.sectionUpcoming")}
            </h2>
            <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3">
              {upcomingTools.map((tool) => {
                const Icon = tool.icon;
                return (
                  <div
                    key={tool.id}
                    className="flex items-start gap-3.5 rounded-[20px] border border-dashed border-[var(--ios-border)] bg-[var(--ios-surface)]/55 p-4 opacity-75 backdrop-blur-sm"
                  >
                    <div
                      className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[13px] bg-gradient-to-br text-white opacity-80 shadow-sm ${tool.iconGradient} ${tool.iconShadow}`}
                    >
                      <Icon className="h-[18px] w-[18px]" strokeWidth={2} />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <h3 className="truncate text-sm font-semibold">
                          {t(tool.titleKey)}
                        </h3>
                        <span className="shrink-0 rounded-full bg-zinc-500/12 px-2 py-0.5 text-[10px] font-medium text-[var(--ios-subtext)]">
                          {t("tools.badgeComingSoon")}
                        </span>
                      </div>
                      <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-[var(--ios-subtext)]">
                        {t(tool.descKey)}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      <QrTextToolModal
        open={qrModalOpen}
        initialMode={qrModalMode}
        onClose={() => setQrModalOpen(false)}
      />
    </AppShell>
  );
}
