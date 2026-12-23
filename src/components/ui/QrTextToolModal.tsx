"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowRightLeft,
  Check,
  Copy,
  Download,
  ExternalLink,
  ImagePlus,
  Loader2,
  QrCode,
  ScanLine,
  Trash2,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useToast } from "@/components/providers/ToastProvider";
import { IosModal } from "@/components/ui/IosModal";
import { copyTextToClipboard } from "@/lib/clipboard";
import { toSafeBookmarkHref } from "@/lib/safe-url";

export type QrToolMode = "encode" | "decode";
type QrErrorLevel = "L" | "M" | "Q" | "H";
type QrExportSize = 256 | 384 | 512;

const MAX_QR_TEXT_LENGTH = 2000;
const ERROR_LEVELS: QrErrorLevel[] = ["L", "M", "Q", "H"];
const EXPORT_SIZES: QrExportSize[] = [256, 384, 512];

interface QrTextToolModalProps {
  open: boolean;
  initialMode?: QrToolMode;
  onClose: () => void;
}

function makeQrFilename(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  return `xhome-qr-${stamp}.png`;
}

/**
 * 本地离线「二维码 / 文本互转」小工具弹窗：
 * - 文本转二维码：动态加载 `qrcode` 实时生成高清晰度二维码，支持容错率/尺寸切换、下载 PNG 与复制图片；
 * - 二维码转文本：动态加载 `jsqr` 本地画布解析，支持拖拽、选图、Ctrl/Cmd+V 粘贴截图，零数据上传。
 */
export function QrTextToolModal({
  open,
  initialMode = "encode",
  onClose,
}: QrTextToolModalProps) {
  const { t } = useI18n();
  const { showToast } = useToast();

  const [mode, setMode] = useState<QrToolMode>(initialMode);

  // Encode state (Text -> QR)
  const [encodeText, setEncodeText] = useState("");
  const [errorLevel, setErrorLevel] = useState<QrErrorLevel>("M");
  const [exportSize, setExportSize] = useState<QrExportSize>(384);
  const [qrDataUrl, setQrDataUrl] = useState<string | null>(null);
  const [qrError, setQrError] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [copiedImg, setCopiedImg] = useState(false);

  // Decode state (QR -> Text)
  const [decoding, setDecoding] = useState(false);
  const [draggingOver, setDraggingOver] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [decodedText, setDecodedText] = useState("");
  const [decodeError, setDecodeError] = useState<string | null>(null);
  const [copiedDecoded, setCopiedDecoded] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const previewUrlRef = useRef<string | null>(null);

  useEffect(() => {
    previewUrlRef.current = previewUrl;
  }, [previewUrl]);

  // Sync mode when modal opens
  useEffect(() => {
    if (open) {
      setMode(initialMode);
    }
  }, [open, initialMode]);

  // Clean up preview blob URL on unmount
  useEffect(() => {
    return () => {
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  // Debounced local QR generation
  useEffect(() => {
    if (!open || mode !== "encode") return;
    const trimmed = encodeText.trim();
    if (!trimmed) {
      setQrDataUrl(null);
      setQrError(null);
      setGenerating(false);
      return;
    }

    let cancelled = false;
    setGenerating(true);
    const timer = window.setTimeout(async () => {
      try {
        const QRCode = await import("qrcode");
        const url = await QRCode.toDataURL(trimmed, {
          width: exportSize,
          margin: 2,
          errorCorrectionLevel: errorLevel,
          color: {
            dark: "#111827",
            light: "#FFFFFF",
          },
        });
        if (!cancelled) {
          setQrDataUrl(url);
          setQrError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setQrDataUrl(null);
          setQrError(
            err instanceof Error ? err.message : t("qrTool.generateFailed")
          );
        }
      } finally {
        if (!cancelled) {
          setGenerating(false);
        }
      }
    }, 110);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, mode, encodeText, errorLevel, exportSize, t]);

  const handleDecodeImageFile = useCallback(
    async (file: File | Blob) => {
      setDecoding(true);
      setDecodeError(null);
      setDecodedText("");

      // Replace old thumbnail blob URL cleanly
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      const nextPreview = URL.createObjectURL(file);
      previewUrlRef.current = nextPreview;
      setPreviewUrl(nextPreview);

      try {
        const { decodeQrFromImageFile } = await import("@/lib/qr-decoder");
        const text = await decodeQrFromImageFile(file);
        setDecodedText(text);
        showToast(t("qrTool.decodeSuccess"), "success");
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : t("qrTool.decodeFailed");
        setDecodeError(msg);
        showToast(msg, "error");
      } finally {
        setDecoding(false);
      }
    },
    [showToast, t]
  );

  // Support Ctrl/Cmd+V paste screenshot anywhere when Decode tab is active
  useEffect(() => {
    if (!open || mode !== "decode" || typeof window === "undefined") return;
    const onPaste = (e: ClipboardEvent) => {
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith("image/")) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            void handleDecodeImageFile(blob);
            return;
          }
        }
      }
    };
    window.addEventListener("paste", onPaste);
    return () => window.removeEventListener("paste", onPaste);
  }, [open, mode, handleDecodeImageFile]);

  const handleDownloadPng = () => {
    if (!qrDataUrl) return;
    const link = document.createElement("a");
    link.href = qrDataUrl;
    link.download = makeQrFilename();
    document.body.appendChild(link);
    link.click();
    link.remove();
    showToast(t("qrTool.downloadSuccess"), "success");
  };

  const handleCopyQrImage = async () => {
    if (!qrDataUrl) return;
    try {
      if (
        typeof navigator === "undefined" ||
        !navigator.clipboard?.write ||
        typeof ClipboardItem === "undefined"
      ) {
        throw new Error("unsupported");
      }
      const resp = await fetch(qrDataUrl);
      const blob = await resp.blob();
      await navigator.clipboard.write([
        new ClipboardItem({ "image/png": blob }),
      ]);
      setCopiedImg(true);
      showToast(t("qrTool.copyImageSuccess"), "success");
      window.setTimeout(() => setCopiedImg(false), 1800);
    } catch {
      showToast(t("qrTool.copyImageUnsupported"), "error");
    }
  };

  const handleCopyDecoded = async () => {
    if (!decodedText) return;
    const ok = await copyTextToClipboard(decodedText);
    if (ok) {
      setCopiedDecoded(true);
      showToast(t("qrTool.copyTextSuccess"), "success");
      window.setTimeout(() => setCopiedDecoded(false), 1800);
    } else {
      showToast(t("common.copyFailed"), "error");
    }
  };

  const handleClearDecode = () => {
    if (previewUrlRef.current) {
      URL.revokeObjectURL(previewUrlRef.current);
      previewUrlRef.current = null;
    }
    setPreviewUrl(null);
    setDecodedText("");
    setDecodeError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const safeDecodedHref =
    decodedText && /^https?:\/\//i.test(decodedText.trim())
      ? toSafeBookmarkHref(decodedText.trim())
      : null;

  return (
    <IosModal
      open={open}
      onClose={onClose}
      title={t("qrTool.modalTitle")}
      subtitle={t("qrTool.modalSubtitle")}
      maxWidthClass="max-w-xl"
    >
      <div className="space-y-4">
        {/* iOS Segmented Mode Switcher */}
        <div
          role="tablist"
          className="grid grid-cols-2 gap-1 rounded-2xl bg-zinc-500/10 p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === "encode"}
            onClick={() => setMode("encode")}
            className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition sm:text-sm ${
              mode === "encode"
                ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
            }`}
          >
            <QrCode className="h-4 w-4 text-[#AF52DE]" />
            <span>{t("qrTool.tabEncode")}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "decode"}
            onClick={() => setMode("decode")}
            className={`flex items-center justify-center gap-1.5 rounded-xl py-2 text-xs font-semibold transition sm:text-sm ${
              mode === "decode"
                ? "bg-[var(--ios-surface)] text-[var(--ios-text)] shadow-sm"
                : "text-[var(--ios-subtext)] hover:text-[var(--ios-text)]"
            }`}
          >
            <ScanLine className="h-4 w-4 text-[#007AFF]" />
            <span>{t("qrTool.tabDecode")}</span>
          </button>
        </div>

        {/* === TAB 1: Text -> QR Code === */}
        {mode === "encode" ? (
          <div className="space-y-4">
            {/* Input Textarea */}
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label
                  htmlFor="qr-encode-input"
                  className="text-xs font-semibold uppercase tracking-wider text-[var(--ios-subtext)]"
                >
                  {t("qrTool.textLabel")}
                </label>
                <div className="flex items-center gap-2.5">
                  <span className="text-[11px] tabular-nums text-[var(--ios-subtext)]">
                    {encodeText.length} / {MAX_QR_TEXT_LENGTH}
                  </span>
                  {encodeText && (
                    <button
                      type="button"
                      onClick={() => setEncodeText("")}
                      className="text-[11px] font-medium text-[var(--ios-subtext)] transition hover:text-[#FF3B30]"
                    >
                      {t("qrTool.clear")}
                    </button>
                  )}
                </div>
              </div>
              <textarea
                id="qr-encode-input"
                rows={4}
                maxLength={MAX_QR_TEXT_LENGTH}
                value={encodeText}
                onChange={(e) => setEncodeText(e.target.value)}
                placeholder={t("qrTool.textPlaceholder")}
                className="ios-input min-h-[104px] w-full resize-none rounded-2xl px-4 py-3 text-sm leading-relaxed"
              />
            </div>

            {/* Compact Options: Error Correction + Export Size */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-zinc-500/6 px-3.5 py-2.5">
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-[var(--ios-subtext)]">
                  {t("qrTool.errorCorrection")}
                </span>
                <div className="flex items-center gap-1">
                  {ERROR_LEVELS.map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setErrorLevel(lvl)}
                      className={`h-6 w-7 rounded-lg text-[11px] font-bold transition ${
                        errorLevel === lvl
                          ? "bg-[var(--ios-tint)] text-white shadow-xs"
                          : "bg-zinc-500/10 text-[var(--ios-subtext)] hover:bg-zinc-500/18"
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center gap-2">
                <span className="text-[11px] font-semibold text-[var(--ios-subtext)]">
                  {t("qrTool.exportSize")}
                </span>
                <div className="flex items-center gap-1">
                  {EXPORT_SIZES.map((sz) => (
                    <button
                      key={sz}
                      type="button"
                      onClick={() => setExportSize(sz)}
                      className={`rounded-lg px-2 py-1 text-[11px] font-semibold tabular-nums transition ${
                        exportSize === sz
                          ? "bg-[var(--ios-tint)] text-white shadow-xs"
                          : "bg-zinc-500/10 text-[var(--ios-subtext)] hover:bg-zinc-500/18"
                      }`}
                    >
                      {sz}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Live QR Preview Box (fixed height prevents any layout shift while typing) */}
            <div className="flex h-[312px] flex-col items-center justify-center rounded-[22px] border border-[var(--ios-border)] bg-zinc-500/4 px-4">
              {qrError ? (
                <div className="flex max-w-xs flex-col items-center justify-center text-center">
                  <p className="text-xs font-medium text-[#FF3B30]">{qrError}</p>
                </div>
              ) : qrDataUrl ? (
                <>
                  <div className="relative rounded-2xl bg-white p-3 shadow-md ring-1 ring-black/5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={qrDataUrl}
                      alt={t("qrTool.previewAlt")}
                      className="h-[200px] w-[200px] rounded-lg object-contain"
                    />
                    {generating && (
                      <span
                        aria-hidden="true"
                        className="absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded-full bg-white/90 shadow-xs"
                      >
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--ios-tint)]" />
                      </span>
                    )}
                  </div>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                    <button
                      type="button"
                      onClick={handleDownloadPng}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ios-tint)] px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-blue-500/25 transition hover:brightness-105 active:scale-95"
                    >
                      <Download className="h-3.5 w-3.5" />
                      {t("qrTool.downloadPng")}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleCopyQrImage()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-500/12 px-4 py-2 text-xs font-semibold transition hover:bg-zinc-500/20 active:scale-95"
                    >
                      {copiedImg ? (
                        <Check className="h-3.5 w-3.5 text-[#34C759]" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                      {copiedImg ? t("common.copied") : t("qrTool.copyImage")}
                    </button>
                  </div>
                </>
              ) : generating ? (
                <div className="flex h-[200px] w-[200px] flex-col items-center justify-center gap-2 rounded-2xl bg-white/80 dark:bg-zinc-800/60">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--ios-tint)]" />
                  <span className="text-xs text-[var(--ios-subtext)]">
                    {t("qrTool.generating")}
                  </span>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-2 text-center">
                  <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#AF52DE]/12 text-[#AF52DE]">
                    <QrCode className="h-6 w-6" />
                  </div>
                  <p className="text-xs font-medium text-[var(--ios-subtext)]">
                    {t("qrTool.emptyPreviewHint")}
                  </p>
                </div>
              )}
            </div>
          </div>
        ) : (
          /* === TAB 2: QR Code -> Text === */
          <div className="space-y-4">
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  void handleDecodeImageFile(file);
                }
              }}
            />

            {/* Drag / Click / Paste Image Dropzone */}
            <div
              role="button"
              tabIndex={0}
              onClick={() => fileInputRef.current?.click()}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  fileInputRef.current?.click();
                }
              }}
              onDragOver={(e) => {
                e.preventDefault();
                setDraggingOver(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                setDraggingOver(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setDraggingOver(false);
                const file = e.dataTransfer.files?.[0];
                if (file) {
                  void handleDecodeImageFile(file);
                }
              }}
              className={`flex cursor-pointer flex-col items-center justify-center rounded-[22px] border-2 border-dashed px-4 py-6 text-center transition ${
                draggingOver
                  ? "border-[var(--ios-tint)] bg-[var(--ios-tint)]/8"
                  : "border-[var(--ios-border)] bg-zinc-500/4 hover:border-[var(--ios-tint)]/50 hover:bg-zinc-500/8"
              }`}
            >
              {decoding ? (
                <div className="flex flex-col items-center gap-2 py-3">
                  <Loader2 className="h-6 w-6 animate-spin text-[var(--ios-tint)]" />
                  <span className="text-xs font-medium text-[var(--ios-subtext)]">
                    {t("qrTool.decoding")}
                  </span>
                </div>
              ) : previewUrl ? (
                <div className="flex w-full flex-col items-center gap-2.5">
                  <div className="relative rounded-xl bg-white p-1.5 shadow-sm ring-1 ring-black/5">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={previewUrl}
                      alt={t("qrTool.uploadedAlt")}
                      className="max-h-[140px] max-w-[180px] rounded-lg object-contain"
                    />
                  </div>
                  <span className="text-[11px] text-[var(--ios-subtext)]">
                    {t("qrTool.dropzoneReplaceHint")}
                  </span>
                </div>
              ) : (
                <>
                  <div className="mb-2.5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#007AFF]/12 text-[#007AFF]">
                    <ImagePlus className="h-5 w-5" />
                  </div>
                  <p className="text-sm font-semibold">
                    {t("qrTool.dropzoneTitle")}
                  </p>
                  <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                    {t("qrTool.dropzoneSubtitle")}
                  </p>
                </>
              )}
            </div>

            {/* Decode error banner */}
            {decodeError && (
              <div className="rounded-2xl border border-[#FF3B30]/25 bg-[#FF3B30]/8 px-3.5 py-2.5 text-xs font-medium text-[#FF3B30]">
                {decodeError}
              </div>
            )}

            {/* Decoded Text Result */}
            {decodedText && (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <label
                    htmlFor="qr-decode-result"
                    className="text-xs font-semibold uppercase tracking-wider text-[var(--ios-subtext)]"
                  >
                    {t("qrTool.decodedResultLabel")}
                  </label>
                  <button
                    type="button"
                    onClick={handleClearDecode}
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--ios-subtext)] transition hover:text-[#FF3B30]"
                  >
                    <Trash2 className="h-3 w-3" />
                    {t("qrTool.clear")}
                  </button>
                </div>

                <textarea
                  id="qr-decode-result"
                  readOnly
                  rows={4}
                  value={decodedText}
                  className="ios-input min-h-[104px] w-full resize-none rounded-2xl px-4 py-3 font-mono text-xs leading-relaxed sm:text-sm"
                />

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleCopyDecoded()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--ios-tint)] px-4 py-2 text-xs font-semibold text-white shadow-sm shadow-blue-500/25 transition hover:brightness-105 active:scale-95"
                  >
                    {copiedDecoded ? (
                      <Check className="h-3.5 w-3.5" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    {copiedDecoded ? t("common.copied") : t("qrTool.copyText")}
                  </button>

                  {safeDecodedHref && (
                    <a
                      href={safeDecodedHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 rounded-xl bg-zinc-500/12 px-3.5 py-2 text-xs font-semibold transition hover:bg-zinc-500/20 active:scale-95"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                      {t("qrTool.openLink")}
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setEncodeText(decodedText);
                      setMode("encode");
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#AF52DE]/12 px-3.5 py-2 text-xs font-semibold text-[#AF52DE] transition hover:bg-[#AF52DE]/20 active:scale-95"
                  >
                    <ArrowRightLeft className="h-3.5 w-3.5" />
                    {t("qrTool.sendToEncode")}
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </IosModal>
  );
}
