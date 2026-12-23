"use client";

import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, Trash2 } from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";

export interface IosConfirmOptions {
  title: string;
  description?: string;
  itemName?: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "danger" | "primary";
}

interface ActiveConfirm extends IosConfirmOptions {
  resolve: (confirmed: boolean) => void;
}

interface ConfirmContextValue {
  confirm: (options: IosConfirmOptions) => Promise<boolean>;
}

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

export function ConfirmProvider({ children }: { children: React.ReactNode }) {
  const { t } = useI18n();
  const [active, setActive] = useState<ActiveConfirm | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);

  const confirm = useCallback(
    (options: IosConfirmOptions): Promise<boolean> => {
      return new Promise<boolean>((resolve) => {
        setActive((prev) => {
          if (prev) prev.resolve(false);
          return {
            confirmText: t("common.delete"),
            cancelText: t("common.cancel"),
            tone: "danger",
            ...options,
            resolve,
          };
        });
      });
    },
    [t]
  );

  const handleClose = useCallback((result: boolean) => {
    setActive((curr) => {
      if (curr) curr.resolve(result);
      return null;
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        handleClose(false);
      }
    };
    // Capture phase so Escape closes only the top confirm dialog when stacked over an IosModal
    window.addEventListener("keydown", onKeyDown, true);
    const t = window.setTimeout(() => cancelBtnRef.current?.focus(), 40);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.clearTimeout(t);
    };
  }, [active, handleClose]);

  const contextValue = useMemo(() => ({ confirm }), [confirm]);
  const isDanger = (active?.tone ?? "danger") === "danger";

  return (
    <ConfirmContext.Provider value={contextValue}>
      {children}

      <AnimatePresence>
        {active && (
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby="ios-confirm-title"
            aria-describedby="ios-confirm-desc"
            className="fixed inset-0 z-[80] flex items-center justify-center p-5"
          >
            {/* iOS Frosted Dimmed Backdrop (non-dismissible on click) */}
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.18 }}
              className="absolute inset-0 bg-black/40 backdrop-blur-md"
            />

            {/* iOS UIAlertController Card */}
            <motion.div
              initial={{ opacity: 0, scale: 1.07, y: 6 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 4 }}
              transition={{ type: "spring", stiffness: 460, damping: 34 }}
              className="relative z-10 w-full max-w-[320px] overflow-hidden rounded-[26px] bg-white/90 shadow-2xl shadow-black/25 ring-1 ring-black/8 backdrop-blur-2xl sm:max-w-[348px] dark:bg-[#1C1C1E]/92 dark:ring-white/12"
            >
              <div className="px-6 pb-5 pt-6 text-center">
                <div
                  className={`mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-[16px] ${
                    isDanger
                      ? "bg-[#FF3B30]/12 text-[#FF3B30]"
                      : "bg-[#007AFF]/12 text-[#007AFF]"
                  }`}
                >
                  {isDanger ? (
                    <Trash2 className="h-5 w-5" strokeWidth={2.2} />
                  ) : (
                    <AlertTriangle className="h-5 w-5" strokeWidth={2.2} />
                  )}
                </div>

                <h3
                  id="ios-confirm-title"
                  className="text-[17px] font-bold tracking-tight text-[var(--ios-text)]"
                >
                  {active.title}
                </h3>

                {active.itemName && (
                  <div className="mt-2 inline-flex max-w-full items-center rounded-xl bg-zinc-500/10 px-3 py-1 text-xs font-semibold text-[var(--ios-text)]">
                    <span className="truncate">{active.itemName}</span>
                  </div>
                )}

                {active.description && (
                  <p
                    id="ios-confirm-desc"
                    className="mt-2 text-[13px] leading-relaxed text-[var(--ios-subtext)]"
                  >
                    {active.description}
                  </p>
                )}
              </div>

              {/* Signature iOS Split Hairline Action Bar */}
              <div className="grid grid-cols-2 divide-x divide-black/10 border-t border-black/10 dark:divide-white/12 dark:border-white/12">
                <button
                  ref={cancelBtnRef}
                  type="button"
                  onClick={() => handleClose(false)}
                  className="py-3.5 text-[16px] font-medium text-[#007AFF] transition hover:bg-black/[0.04] active:bg-black/[0.08] focus:outline-none dark:text-[#0A84FF] dark:hover:bg-white/[0.06] dark:active:bg-white/[0.1]"
                >
                  {active.cancelText}
                </button>
                <button
                  type="button"
                  onClick={() => handleClose(true)}
                  className={`py-3.5 text-[16px] font-semibold transition focus:outline-none ${
                    isDanger
                      ? "text-[#FF3B30] hover:bg-[#FF3B30]/[0.08] active:bg-[#FF3B30]/[0.15] dark:text-[#FF453A]"
                      : "text-[#007AFF] hover:bg-[#007AFF]/[0.08] active:bg-[#007AFF]/[0.15] dark:text-[#0A84FF]"
                  }`}
                >
                  {active.confirmText}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </ConfirmContext.Provider>
  );
}

export function useConfirm() {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error("useConfirm must be used within ConfirmProvider");
  }
  return ctx;
}
