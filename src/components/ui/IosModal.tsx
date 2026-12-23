"use client";

import React, { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { X } from "lucide-react";
import { Drawer } from "vaul";
import { useI18n } from "@/components/providers/I18nProvider";

interface IosModalProps {
  open: boolean;
  onClose: () => void;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  maxWidthClass?: string;
  /** Disable Escape / close button while an async submission is in progress */
  disableClose?: boolean;
}

export function IosModal({
  open,
  onClose,
  title,
  subtitle,
  children,
  maxWidthClass = "max-w-lg",
  disableClose = false,
}: IosModalProps) {
  const { t } = useI18n();
  const titleId = useId();
  const [isMobile, setIsMobile] = useState(false);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    const mq = window.matchMedia("(max-width: 767px)");
    const update = () => setIsMobile(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);

  // Lock background page scroll while desktop modal is open
  useEffect(() => {
    if (!open || isMobile || typeof document === "undefined") return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [open, isMobile]);

  // Allow Escape key to dismiss desktop modal (ConfirmProvider intercepts Escape in capture phase first)
  useEffect(() => {
    if (!open || isMobile || disableClose || typeof window === "undefined") {
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isMobile, disableClose, onClose]);

  if (isMobile) {
    return (
      <Drawer.Root
        open={open}
        dismissible={!disableClose}
        onOpenChange={(v) => {
          if (!v && !disableClose) onClose();
        }}
      >
        <Drawer.Portal>
          <Drawer.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-sm" />
          <Drawer.Content
            onPointerDownOutside={(e) => e.preventDefault()}
            onInteractOutside={(e) => e.preventDefault()}
            onEscapeKeyDown={(e) => {
              if (disableClose) e.preventDefault();
            }}
            className="fixed inset-x-0 bottom-0 z-50 flex max-h-[90dvh] flex-col rounded-t-[26px] bg-[var(--ios-surface)] outline-none"
          >
            <div className="relative shrink-0 border-b border-[var(--ios-border)] pb-3.5 pl-5 pr-14 pt-2.5">
              <div className="mx-auto mb-2.5 h-1.5 w-10 rounded-full bg-zinc-300 dark:bg-zinc-600" />
              <button
                type="button"
                disabled={disableClose}
                aria-label={t("common.closeModal")}
                onClick={() => {
                  if (!disableClose) onClose();
                }}
                className="absolute right-3.5 top-3.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-500/15 text-[var(--ios-subtext)] transition active:scale-90 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
              <Drawer.Title className="text-[17px] font-semibold tracking-tight">
                {title}
              </Drawer.Title>
              {subtitle && (
                <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                  {subtitle}
                </p>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 pb-safe">
              {children}
            </div>
          </Drawer.Content>
        </Drawer.Portal>
      </Drawer.Root>
    );
  }

  if (!mounted) return null;

  // Render desktop modal in a document.body Portal so ancestor CSS transforms
  // (e.g. tab transitions) never hijack `position: fixed` or push the header off-screen.
  return createPortal(
    <AnimatePresence>
      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6"
        >
          <motion.div
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="fixed inset-0 bg-black/35 backdrop-blur-md"
          />
          <motion.div
            initial={{ opacity: 0, scale: 0.94, y: 12 }}
            animate={{ opacity: 1, scale: 1, y: 0 }}
            exit={{ opacity: 0, scale: 0.95, y: 8 }}
            transition={{ type: "spring", stiffness: 400, damping: 32 }}
            className={`relative z-10 flex max-h-[min(88dvh,calc(100dvh-2rem))] w-full flex-col overflow-hidden rounded-[24px] ios-glass shadow-2xl ${maxWidthClass}`}
          >
            <div className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--ios-border)] px-6 py-4">
              <div className="min-w-0">
                <h2
                  id={titleId}
                  className="text-[18px] font-semibold tracking-tight"
                >
                  {title}
                </h2>
                {subtitle && (
                  <p className="mt-0.5 text-xs leading-relaxed text-[var(--ios-subtext)]">
                    {subtitle}
                  </p>
                )}
              </div>
              <button
                type="button"
                disabled={disableClose}
                aria-label={t("common.closeModal")}
                onClick={() => {
                  if (!disableClose) onClose();
                }}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-zinc-500/15 text-[var(--ios-subtext)] transition hover:bg-zinc-500/25 active:scale-90 disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              {children}
            </div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>,
    document.body
  );
}
