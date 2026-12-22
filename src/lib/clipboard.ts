/**
 * 兼容所有浏览器的剪贴板复制工具：
 * 1. 优先使用现代 Clipboard API（HTTPS / localhost 安全上下文）；
 * 2. 若在局域网 HTTP、Safari/WebView 或 Vaul/Radix 焦点锁定弹窗内失败，
 *    自动将临时 textarea 挂载至最近的 dialog 容器（避免被焦点陷阱抢走选区）后降级执行 `execCommand("copy")`。
 */
export async function copyTextToClipboard(
  text: string,
  anchorEl?: HTMLElement | null
): Promise<boolean> {
  if (!text) return false;

  if (
    typeof navigator !== "undefined" &&
    navigator.clipboard &&
    typeof navigator.clipboard.writeText === "function"
  ) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to legacy textarea fallback
    }
  }

  if (typeof document === "undefined") return false;

  const container =
    (anchorEl?.closest('[role="dialog"]') as HTMLElement | null) ||
    document.body;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.setAttribute("readonly", "");
  textarea.style.position = "fixed";
  textarea.style.top = "-9999px";
  textarea.style.left = "-9999px";
  textarea.style.opacity = "0";
  textarea.style.pointerEvents = "none";
  container.appendChild(textarea);

  const prevActive = document.activeElement as HTMLElement | null;
  try {
    textarea.focus({ preventScroll: true });
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    prevActive?.focus?.({ preventScroll: true });
  }
}
