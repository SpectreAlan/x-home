"use client";

import { useEffect } from "react";
import { getActiveClientLocale, translate } from "@/lib/i18n";

export function AntiDebugGuard() {
  useEffect(() => {
    const isProd = process.env.NODE_ENV === "production";
    const disabled = process.env.NEXT_PUBLIC_DISABLE_ANTIDEBUG === "true";
    if (!isProd || disabled) return;

    // Suppress console methods in production
    const noop = () => {};
    try {
      console.log = noop;
      console.info = noop;
      console.debug = noop;
      console.warn = noop;
      console.table = noop;
    } catch {
      // Ignore readonly console environments
    }

    // Intercept common inspection shortcuts
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key === "F12" ||
        ((e.ctrlKey || e.metaKey) &&
          e.shiftKey &&
          ["I", "J", "C", "i", "j", "c"].includes(e.key)) ||
        ((e.ctrlKey || e.metaKey) && ["U", "u"].includes(e.key))
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ["INPUT", "TEXTAREA"].includes(target.tagName)) return;
      e.preventDefault();
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("contextmenu", onContextMenu, true);

    let cancelled = false;
    import("disable-devtool")
      .then((mod) => {
        if (cancelled) return;
        const DisableDevtool = mod.default;
        DisableDevtool({
          disableMenu: true,
          disableSelect: false,
          disableCopy: false,
          disableCut: false,
          disablePaste: false,
          clearLog: true,
          interval: 800,
          ondevtoolopen: () => {
            try {
              window.dispatchEvent(new Event("xhome:anti-debug-lock"));
              sessionStorage.clear();
            } catch {
              // ignore
            }
            const activeLocale = getActiveClientLocale();
            const title = translate(activeLocale, "antiDebug.title");
            const desc = translate(activeLocale, "antiDebug.desc");
            document.body.innerHTML = `<div style="display:flex;height:100vh;align-items:center;justify-content:center;font-family:-apple-system,sans-serif;background:#000;color:#fff;text-align:center;padding:24px;"><div><h2 style="font-size:20px;margin-bottom:8px;">${title}</h2><p style="color:#98989d;font-size:14px;">${desc}</p></div></div>`;
          },
        });
      })
      .catch(() => {
        // Ignore load errors
      });

    return () => {
      cancelled = true;
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
    };
  }, []);

  return null;
}
