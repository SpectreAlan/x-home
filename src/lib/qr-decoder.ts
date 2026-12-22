"use client";

import jsQR from "jsqr";
import { getActiveClientLocale } from "./i18n";

function decodeCanvasRegion(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): string | null {
  const imageData = ctx.getImageData(0, 0, width, height);
  const result = jsQR(imageData.data, width, height, {
    inversionAttempts: "attemptBoth",
  });
  return result?.data?.trim() || null;
}

/**
 * Decodes a QR code from an image File/Blob purely in the browser via Canvas + jsQR.
 * Never uploads the image to any server.
 */
export async function decodeQrFromImageFile(file: File | Blob): Promise<string> {
  const isEn = getActiveClientLocale() === "en";
  if (!file.type.startsWith("image/") && file.type !== "") {
    throw new Error(
      isEn
        ? "Please select a valid image file (PNG / JPG / WebP, etc.)"
        : "请选择有效的图片文件（PNG / JPG / WebP 等）"
    );
  }
  if (file.size > 15 * 1024 * 1024) {
    throw new Error(
      isEn
        ? "QR image is too large (max 15 MB). Please crop and retry."
        : "二维码图片过大（上限 15 MB），请裁剪后重试"
    );
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () =>
        reject(
          new Error(
            isEn
              ? "Unable to load this image. Please verify it is not corrupted."
              : "无法加载该图片，请确认图片未损坏"
          )
        );
      el.src = objectUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (!naturalW || !naturalH) {
      throw new Error(
        isEn
          ? "Invalid image dimensions; cannot decode QR code."
          : "图片尺寸异常，无法解析二维码"
      );
    }

    // Try up to 3 resolutions (original/capped 1600px, 1024px, 640px) so both
    // tight QR crops and full-screen screenshots decode reliably.
    const maxDims = [1600, 1024, 640];
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      throw new Error(
        isEn
          ? "Local canvas decoding is not supported in this browser."
          : "当前浏览器不支持本地画布解码"
      );
    }

    for (const maxDim of maxDims) {
      const scale = Math.min(1, maxDim / Math.max(naturalW, naturalH));
      const w = Math.max(1, Math.round(naturalW * scale));
      const h = Math.max(1, Math.round(naturalH * scale));
      canvas.width = w;
      canvas.height = h;
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const decoded = decodeCanvasRegion(ctx, w, h);
      if (decoded) {
        return decoded;
      }
    }

    throw new Error(
      isEn
        ? "No clear QR code detected in the image. Try cropping closer to the QR code."
        : "未在图片中识别到清晰的二维码，建议裁剪仅保留二维码区域后重试"
    );
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
