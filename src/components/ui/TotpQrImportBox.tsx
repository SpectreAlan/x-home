"use client";

import React, { useRef, useState } from "react";
import { ImageUp, Link2, QrCode } from "lucide-react";
import { useToast } from "@/components/providers/ToastProvider";
import { parseOtpAuthUri, type ParsedOtpAuth } from "@/lib/crypto/totp";
import { decodeQrFromImageFile } from "@/lib/qr-decoder";

export function TotpQrImportBox({
  onParsed,
  compact = false,
}: {
  onParsed: (parsed: ParsedOtpAuth) => void;
  compact?: boolean;
}) {
  const { showToast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [decoding, setDecoding] = useState(false);
  const [uriInput, setUriInput] = useState("");
  const [showUriInput, setShowUriInput] = useState(false);

  const handleDecodedString = (rawText: string, sourceLabel: string) => {
    const parsed = parseOtpAuthUri(rawText);
    onParsed(parsed);
    setUriInput("");
    setShowUriInput(false);
    showToast(
      `已通过${sourceLabel}自动导入「${parsed.issuer}」2FA 密钥`,
      "success"
    );
  };

  const handleImageFile = async (file: File | Blob | null | undefined) => {
    if (!file) return;
    setDecoding(true);
    try {
      const decodedText = await decodeQrFromImageFile(file);
      handleDecodedString(decodedText, "二维码");
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : "二维码识别失败，请重试",
        "error"
      );
    } finally {
      setDecoding(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    }
  };

  const handlePaste = (e: React.ClipboardEvent) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        const blob = item.getAsFile();
        void handleImageFile(blob);
        return;
      }
    }
  };

  const handleParseUri = () => {
    if (!uriInput.trim()) {
      showToast("请先粘贴 otpauth:// 链接", "error");
      return;
    }
    try {
      handleDecodedString(uriInput, "链接");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "链接格式无效", "error");
    }
  };

  return (
    <div
      onPaste={handlePaste}
      className={`rounded-2xl border border-dashed border-[#00B8B0]/45 bg-[#00B8B0]/6 ${
        compact ? "p-3" : "p-3.5"
      }`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-xl bg-[#00B8B0]/15 text-[#008E88] dark:text-[#30D5C8]">
            <QrCode className="h-4 w-4" />
          </span>
          <div>
            <p className="text-xs font-semibold">二维码快速导入（纯本地解析）</p>
            <p className="text-[11px] text-[var(--ios-subtext)]">
              支持选择二维码截图、拍照或直接 Ctrl+V 粘贴截图
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={(e) => void handleImageFile(e.target.files?.[0])}
          />
          <button
            type="button"
            disabled={decoding}
            onClick={() => fileInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-xl bg-[#00B8B0] px-3 py-1.5 text-xs font-semibold text-white shadow-xs transition hover:opacity-90 disabled:opacity-50"
          >
            <ImageUp className="h-3.5 w-3.5" />
            {decoding ? "识别中..." : "导入二维码"}
          </button>
          <button
            type="button"
            onClick={() => setShowUriInput((v) => !v)}
            className="inline-flex items-center gap-1 rounded-xl bg-zinc-500/12 px-2.5 py-1.5 text-xs font-medium text-[var(--ios-text)] transition hover:bg-zinc-500/20"
          >
            <Link2 className="h-3.5 w-3.5" />
            粘贴链接
          </button>
        </div>
      </div>

      {showUriInput && (
        <div className="mt-2.5 flex gap-2">
          <input
            type="text"
            value={uriInput}
            onChange={(e) => setUriInput(e.target.value)}
            placeholder="粘贴 otpauth://totp/..."
            className="ios-input min-w-0 flex-1 rounded-xl px-3 py-2 font-mono text-xs"
          />
          <button
            type="button"
            onClick={handleParseUri}
            className="shrink-0 rounded-xl bg-[var(--ios-tint)] px-3 py-2 text-xs font-semibold text-white transition hover:opacity-90"
          >
            解析填充
          </button>
        </div>
      )}
    </div>
  );
}
