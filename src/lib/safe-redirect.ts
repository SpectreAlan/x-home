const ALLOWED_REDIRECT_PREFIXES = [
  "/",
  "/notes",
  "/bookmarks",
  "/totp",
  "/reminders",
  "/files",
  "/tools",
  "/settings",
  "/admin",
];

/**
 * Strictly validates an in-app post-login redirect target against the current origin.
 * Rejects external origins, protocol-relative URLs, backslashes (raw or encoded),
 * control characters, and paths outside allowed application routes.
 */
export function sanitizeSafeRedirectPath(
  raw: string | null | undefined,
  currentOrigin: string
): string {
  if (!raw) return "/";
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return "/";

  // Reject control chars, backslashes, or encoded backslashes
  if (
    /[\u0000-\u001f\u007f\\]/.test(trimmed) ||
    /%5c/i.test(trimmed) ||
    /%00/i.test(trimmed) ||
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//")
  ) {
    return "/";
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed, currentOrigin);
  } catch {
    return "/";
  }

  if (parsed.origin !== currentOrigin) {
    return "/";
  }

  const normalizedPath = parsed.pathname;
  const isAllowed = ALLOWED_REDIRECT_PREFIXES.some((prefix) =>
    prefix === "/"
      ? normalizedPath === "/"
      : normalizedPath === prefix || normalizedPath.startsWith(`${prefix}/`)
  );

  if (!isAllowed) {
    return "/";
  }

  return `${normalizedPath}${parsed.search}${parsed.hash}`;
}
