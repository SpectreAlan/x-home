"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  BellPlus,
  Globe,
  Lock,
  Send,
  ShieldPlus,
  StickyNote,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useVault } from "@/components/providers/VaultProvider";
import {
  OPEN_QUICK_PUSH_EVENT,
  QuickPushModal,
  dispatchOpenQuickPush,
} from "@/components/ui/QuickPushModal";
import type { TranslationKey } from "@/lib/i18n";

export type QuickCreateTarget = "notes" | "reminders" | "bookmarks" | "totp";
export const QUICK_CREATE_EVENT = "xhome:quick-create";

const POS_STORAGE_KEY = "xhome:robot-dock-pos";
const ROBOT_WIDTH = 68;
const ROBOT_HEIGHT = 74;
const DRAG_THRESHOLD_PX = 6;
const RING_RADIUS_PX = 58;

interface DockPos {
  x: number;
  y: number;
}

interface RadialActionItem {
  id: "lock" | "quickPush" | QuickCreateTarget;
  labelKey: TranslationKey;
  icon: typeof Lock;
  /** Angle in degrees around the palm-cradled ring (-90 = top, clockwise, 60° spacing) */
  angleDeg: number;
  orbGradient: string;
  orbShadow: string;
  glowColor: string;
  route?: string;
}

const RADIAL_ACTIONS: RadialActionItem[] = [
  {
    id: "lock",
    labelKey: "robotDock.lock",
    icon: Lock,
    angleDeg: -90,
    orbGradient: "from-[#38BDF8] via-[#0A84FF] to-[#5856D6]",
    orbShadow:
      "shadow-[0_8px_18px_-3px_rgba(10,132,255,0.58),inset_0_2px_3px_rgba(255,255,255,0.55),inset_0_-3px_6px_rgba(20,30,110,0.45)]",
    glowColor: "rgba(10, 132, 255, 0.55)",
  },
  {
    id: "notes",
    labelKey: "robotDock.newNote",
    icon: StickyNote,
    angleDeg: -30,
    orbGradient: "from-[#FFD60A] via-[#FF9500] to-[#FF5E00]",
    orbShadow:
      "shadow-[0_8px_18px_-3px_rgba(255,149,0,0.55),inset_0_2px_3px_rgba(255,255,255,0.55),inset_0_-3px_6px_rgba(140,55,0,0.4)]",
    glowColor: "rgba(255, 149, 0, 0.55)",
    route: "/notes",
  },
  {
    id: "reminders",
    labelKey: "robotDock.newReminder",
    icon: BellPlus,
    angleDeg: 30,
    orbGradient: "from-[#FF6B6B] via-[#FF3B30] to-[#C81E1E]",
    orbShadow:
      "shadow-[0_8px_18px_-3px_rgba(255,59,48,0.55),inset_0_2px_3px_rgba(255,255,255,0.52),inset_0_-3px_6px_rgba(120,10,20,0.45)]",
    glowColor: "rgba(255, 59, 48, 0.55)",
    route: "/reminders",
  },
  {
    id: "quickPush",
    labelKey: "robotDock.sendPush",
    icon: Send,
    angleDeg: 90,
    orbGradient: "from-[#67E8F9] via-[#06B6D4] to-[#0284C7]",
    orbShadow:
      "shadow-[0_8px_18px_-3px_rgba(6,182,212,0.55),inset_0_2px_3px_rgba(255,255,255,0.55),inset_0_-3px_6px_rgba(8,75,115,0.45)]",
    glowColor: "rgba(6, 182, 212, 0.55)",
  },
  {
    id: "bookmarks",
    labelKey: "robotDock.newBookmark",
    icon: Globe,
    angleDeg: 150,
    orbGradient: "from-[#8E8CFF] via-[#5856D6] to-[#3B36B5]",
    orbShadow:
      "shadow-[0_8px_18px_-3px_rgba(88,86,214,0.55),inset_0_2px_3px_rgba(255,255,255,0.52),inset_0_-3px_6px_rgba(30,25,110,0.48)]",
    glowColor: "rgba(88, 86, 214, 0.55)",
    route: "/bookmarks",
  },
  {
    id: "totp",
    labelKey: "robotDock.newTotp",
    icon: ShieldPlus,
    angleDeg: 210,
    orbGradient: "from-[#40E0D0] via-[#00B8B0] to-[#007F79]",
    orbShadow:
      "shadow-[0_8px_18px_-3px_rgba(0,184,176,0.55),inset_0_2px_3px_rgba(255,255,255,0.52),inset_0_-3px_6px_rgba(0,75,72,0.45)]",
    glowColor: "rgba(0, 184, 176, 0.55)",
    route: "/totp",
  },
];

function clampPosition(x: number, y: number): DockPos {
  if (typeof window === "undefined") return { x, y };
  const pad = 10;
  const bottomPad = window.innerWidth < 768 ? 78 : 12;
  const maxX = Math.max(pad, window.innerWidth - ROBOT_WIDTH - pad);
  const maxY = Math.max(pad, window.innerHeight - ROBOT_HEIGHT - bottomPad);
  return {
    x: Math.min(Math.max(pad, Math.round(x)), maxX),
    y: Math.min(Math.max(pad, Math.round(y)), maxY),
  };
}

/**
 * 3D 立体风格可拖拽动画机器人快捷悬浮助手：
 * - 默认停靠右下角，支持鼠标/触屏自由拖拽至屏幕任意位置并持久化记忆；
 * - 鼠标移入或点击后，机器人根据停靠象限自适应伸出机械臂，手掌投射全息光束托举 6 枚 3D 环形快捷按钮；
 * - 环形按钮默认仅展示图标，悬停/聚焦显示名称；支持一键锁屏、自定义消息推送以及 4 大模块快捷新增。
 */
export function FloatingRobotDock() {
  const router = useRouter();
  const pathname = usePathname();
  const { lockVault } = useVault();
  const { t } = useI18n();
  const svgUid = useId().replace(/:/g, "");

  const [open, setOpen] = useState(false);
  const [hoveredId, setHoveredId] = useState<RadialActionItem["id"] | null>(
    null
  );
  const [pos, setPos] = useState<DockPos | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [quadrant, setQuadrant] = useState<{
    openRight: boolean;
    openDown: boolean;
  }>({ openRight: false, openDown: false });

  // Global QuickPushModal state hosted here so any page or dock button can open it
  const [pushModalOpen, setPushModalOpen] = useState(false);
  const [pushInitialChannelId, setPushInitialChannelId] = useState<
    string | undefined
  >(undefined);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const hoverOpenedAtRef = useRef<number>(0);

  // Drag tracking refs (no re-render per pixel until threshold crossed)
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    pointerId: number;
    startClientX: number;
    startClientY: number;
    originX: number;
    originY: number;
    lastPos: DockPos;
  }>({
    active: false,
    moved: false,
    pointerId: -1,
    startClientX: 0,
    startClientY: 0,
    originX: 0,
    originY: 0,
    lastPos: { x: 0, y: 0 },
  });
  const suppressNextClickRef = useRef(false);

  // Restore persisted drag position & keep clamped on viewport resize
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(POS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<DockPos>;
        if (
          typeof parsed.x === "number" &&
          typeof parsed.y === "number" &&
          Number.isFinite(parsed.x) &&
          Number.isFinite(parsed.y)
        ) {
          setPos(clampPosition(parsed.x, parsed.y));
        }
      }
    } catch {
      // ignore storage errors
    }

    const onResize = () => {
      setPos((curr) => (curr ? clampPosition(curr.x, curr.y) : null));
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Listen for global open-quick-push events (from Robot Dock or Toolbox page)
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onOpenPush = (e: Event) => {
      const detail = (e as CustomEvent<{ channelId?: string }>).detail;
      setPushInitialChannelId(detail?.channelId);
      setPushModalOpen(true);
    };
    window.addEventListener(OPEN_QUICK_PUSH_EVENT, onOpenPush);
    return () => window.removeEventListener(OPEN_QUICK_PUSH_EVENT, onOpenPush);
  }, []);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpen(false);
      setHoveredId(null);
    }, 260);
  }, [clearCloseTimer]);

  const syncQuadrant = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    setQuadrant({
      openRight: rect.left < 196,
      openDown: rect.top < 196,
    });
  }, []);

  const handlePointerEnter = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse" || dragRef.current.active) return;
      clearCloseTimer();
      syncQuadrant();
      setOpen((prev) => {
        if (!prev) {
          hoverOpenedAtRef.current = Date.now();
        }
        return true;
      });
    },
    [clearCloseTimer, syncQuadrant]
  );

  const handlePointerLeave = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse" || dragRef.current.active) return;
      scheduleClose();
    },
    [scheduleClose]
  );

  // Free drag handlers on the robot button
  const handleButtonPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;

    dragRef.current = {
      active: true,
      moved: false,
      pointerId: e.pointerId,
      startClientX: e.clientX,
      startClientY: e.clientY,
      originX: rect.left,
      originY: rect.top,
      lastPos: { x: rect.left, y: rect.top },
    };

    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // ignore if unsupported
    }
  };

  const handleButtonPointerMove = (
    e: React.PointerEvent<HTMLButtonElement>
  ) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const dx = e.clientX - drag.startClientX;
    const dy = e.clientY - drag.startClientY;

    if (!drag.moved) {
      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      drag.moved = true;
      clearCloseTimer();
      setOpen(false);
      setHoveredId(null);
      setIsDragging(true);
    }

    const next = clampPosition(drag.originX + dx, drag.originY + dy);
    drag.lastPos = next;
    setPos(next);
  };

  const finishDrag = (e: React.PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag.active || drag.pointerId !== e.pointerId) return;

    const wasMoved = drag.moved;
    drag.active = false;
    drag.moved = false;
    drag.pointerId = -1;

    try {
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId);
      }
    } catch {
      // ignore
    }

    if (wasMoved) {
      suppressNextClickRef.current = true;
      setIsDragging(false);
      try {
        window.localStorage.setItem(
          POS_STORAGE_KEY,
          JSON.stringify(drag.lastPos)
        );
      } catch {
        // ignore storage errors
      }
      window.setTimeout(() => {
        suppressNextClickRef.current = false;
      }, 80);
    }
  };

  useEffect(() => {
    return () => clearCloseTimer();
  }, [clearCloseTimer]);

  // Close on outside click or Escape key
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        clearCloseTimer();
        setOpen(false);
        setHoveredId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        clearCloseTimer();
        setOpen(false);
        setHoveredId(null);
      }
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [open, clearCloseTimer]);

  const handleAction = (item: RadialActionItem) => {
    clearCloseTimer();
    setOpen(false);
    setHoveredId(null);

    if (item.id === "lock") {
      void lockVault("manual");
      return;
    }

    if (item.id === "quickPush") {
      dispatchOpenQuickPush();
      return;
    }

    if (item.route && pathname === item.route) {
      window.dispatchEvent(
        new CustomEvent(QUICK_CREATE_EVENT, {
          detail: { target: item.id },
        })
      );
      return;
    }

    if (item.route) {
      router.push(`${item.route}?new=1`);
    }
  };

  const hoveredItem = hoveredId
    ? RADIAL_ACTIONS.find((a) => a.id === hoveredId) ?? null
    : null;

  const { openRight, openDown } = quadrant;

  // Quadrant-aware positioning so radial menu + beam never clip off screen
  const ringPosStyle: React.CSSProperties = {
    left: openRight ? 50 : -158,
    top: openDown ? 56 : -164,
  };
  const bridgePosStyle: React.CSSProperties = {
    left: openRight ? -6 : -172,
    top: openDown ? -4 : -174,
  };
  const enterOffset = {
    x: openRight ? -44 : 44,
    y: openDown ? -44 : 48,
  };
  const beamTransform = `scale(${openRight ? -1 : 1}, ${openDown ? -1 : 1})`;

  return (
    <>
      <div
        ref={containerRef}
        onPointerEnter={handlePointerEnter}
        onPointerLeave={handlePointerLeave}
        style={pos ? { left: pos.x, top: pos.y } : undefined}
        className={`fixed z-40 select-none ${
          pos ? "" : "bottom-24 right-4 md:bottom-7 md:right-7"
        }`}
      >
        {/* Invisible generous hover bridge connecting robot & palm-cradled ring when open */}
        {open && !isDragging && (
          <div
            aria-hidden="true"
            style={bridgePosStyle}
            className="pointer-events-auto absolute h-[248px] w-[246px] rounded-full"
          />
        )}

        {/* Palm-Cradled Holographic Radial Menu */}
        <AnimatePresence>
          {open && !isDragging && (
            <motion.div
              initial={{
                opacity: 0,
                scale: 0.35,
                x: enterOffset.x,
                y: enterOffset.y,
              }}
              animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
              exit={{
                opacity: 0,
                scale: 0.35,
                x: enterOffset.x,
                y: enterOffset.y,
              }}
              transition={{ type: "spring", stiffness: 360, damping: 25 }}
              style={ringPosStyle}
              className="pointer-events-none absolute h-[176px] w-[176px]"
              role="menu"
              aria-label={t("robotDock.toggleAria")}
            >
              {/* Soft Holographic Projection Cone rising from Robot's Outstretched Palm */}
              <motion.svg
                viewBox="0 0 180 180"
                style={{ transform: beamTransform }}
                className="pointer-events-none absolute -inset-3 h-[200px] w-[200px] overflow-visible"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.2 }}
                aria-hidden="true"
              >
                <defs>
                  <linearGradient
                    id={`holoBeam-${svgUid}`}
                    x1="158"
                    y1="170"
                    x2="78"
                    y2="78"
                    gradientUnits="userSpaceOnUse"
                  >
                    <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.48" />
                    <stop offset="55%" stopColor="#0A84FF" stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#5856D6" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path
                  d="M158 170 L42 110 L114 36 Z"
                  fill={`url(#holoBeam-${svgUid})`}
                />
              </motion.svg>

              {/* 3D Frosted Circular Halo Ring cradled above the palm */}
              <div className="pointer-events-none absolute left-1/2 top-1/2 h-[126px] w-[126px] -translate-x-1/2 -translate-y-1/2">
                <div className="absolute inset-0 rounded-full border border-sky-400/35 bg-gradient-to-br from-white/55 via-sky-100/25 to-indigo-200/20 shadow-[0_12px_34px_rgba(10,132,255,0.22),inset_0_1px_2px_rgba(255,255,255,0.75)] backdrop-blur-md dark:border-sky-300/25 dark:from-slate-800/60 dark:via-sky-950/35 dark:to-indigo-950/35 dark:shadow-[0_12px_34px_rgba(10,132,255,0.32),inset_0_1px_2px_rgba(255,255,255,0.16)]" />
                {/* Subtle slow-orbiting holographic inner tech ring */}
                <motion.svg
                  viewBox="0 0 120 120"
                  className="absolute inset-0 h-full w-full"
                  animate={{ rotate: 360 }}
                  transition={{
                    duration: 18,
                    repeat: Infinity,
                    ease: "linear",
                  }}
                  aria-hidden="true"
                >
                  <circle
                    cx="60"
                    cy="60"
                    r="48"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.2"
                    strokeDasharray="6 8"
                    className="text-sky-500/40 dark:text-sky-300/35"
                  />
                </motion.svg>

                {/* Center Holographic Energy Core (glows in hovered action's color) */}
                <motion.div
                  animate={{
                    scale: hoveredItem ? 1.2 : [1, 1.12, 1],
                    boxShadow: hoveredItem
                      ? `0 0 18px 4px ${hoveredItem.glowColor}`
                      : "0 0 14px 2px rgba(56,189,248,0.4)",
                  }}
                  transition={
                    hoveredItem
                      ? { duration: 0.2 }
                      : { duration: 2.2, repeat: Infinity, ease: "easeInOut" }
                  }
                  className="absolute left-1/2 top-1/2 h-3.5 w-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-gradient-to-br from-white via-sky-300 to-[#0A84FF]"
                />
              </div>

              {/* 6 Circularly-Arranged 3D Icon Orb Buttons */}
              {RADIAL_ACTIONS.map((item, idx) => {
                const Icon = item.icon;
                const rad = (item.angleDeg * Math.PI) / 180;
                const x = Math.round(Math.cos(rad) * RING_RADIUS_PX);
                const y = Math.round(Math.sin(rad) * RING_RADIUS_PX);
                const isHovered = hoveredId === item.id;
                const label = t(item.labelKey);

                return (
                  <motion.div
                    key={item.id}
                    initial={{ opacity: 0, x: 0, y: 0, scale: 0.3 }}
                    animate={{ opacity: 1, x, y, scale: 1 }}
                    exit={{ opacity: 0, x: 0, y: 0, scale: 0.3 }}
                    transition={{
                      type: "spring",
                      stiffness: 420,
                      damping: 24,
                      delay: idx * 0.028,
                    }}
                    style={{ zIndex: isHovered ? 35 : 20 }}
                    className="pointer-events-auto absolute left-1/2 top-1/2 -ml-[21px] -mt-[21px]"
                  >
                    {/* Tooltip pill: hidden by default, pops cleanly above the icon on hover/focus */}
                    <AnimatePresence>
                      {isHovered && (
                        <motion.div
                          initial={{ opacity: 0, y: 5, scale: 0.9 }}
                          animate={{ opacity: 1, y: 0, scale: 1 }}
                          exit={{ opacity: 0, y: 4, scale: 0.92 }}
                          transition={{ duration: 0.14 }}
                          className="pointer-events-none absolute -top-9 left-1/2 z-40 -translate-x-1/2 whitespace-nowrap rounded-full bg-[#1C1C1E]/92 px-2.5 py-1 text-[11px] font-semibold text-white shadow-lg ring-1 ring-white/15 backdrop-blur-md dark:bg-white/95 dark:text-[#1C1C1E] dark:ring-black/10"
                        >
                          {label}
                        </motion.div>
                      )}
                    </AnimatePresence>

                    <motion.button
                      type="button"
                      role="menuitem"
                      aria-label={label}
                      onMouseEnter={() => setHoveredId(item.id)}
                      onMouseLeave={() =>
                        setHoveredId((curr) =>
                          curr === item.id ? null : curr
                        )
                      }
                      onFocus={() => setHoveredId(item.id)}
                      onBlur={() =>
                        setHoveredId((curr) =>
                          curr === item.id ? null : curr
                        )
                      }
                      onClick={() => handleAction(item)}
                      whileHover={{ scale: 1.16, y: -2 }}
                      whileTap={{ scale: 0.92 }}
                      className={`relative flex h-[42px] w-[42px] items-center justify-center rounded-full bg-gradient-to-br text-white transition-shadow focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ios-tint)] focus-visible:ring-offset-2 ${item.orbGradient} ${item.orbShadow}`}
                    >
                      {/* 3D glossy top-left specular crescent */}
                      <span
                        aria-hidden="true"
                        className="pointer-events-none absolute left-1.5 top-1 h-2.5 w-5 -rotate-12 rounded-full bg-white/40 blur-[0.5px]"
                      />
                      <Icon
                        className="relative z-10 h-[18px] w-[18px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]"
                        strokeWidth={2.2}
                      />
                    </motion.button>
                  </motion.div>
                );
              })}
            </motion.div>
          )}
        </AnimatePresence>

        {/* 3D Animated Floating & Draggable Robot Buddy Trigger Button */}
        <motion.button
          type="button"
          onPointerDown={handleButtonPointerDown}
          onPointerMove={handleButtonPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onClick={() => {
            if (suppressNextClickRef.current) return;
            clearCloseTimer();
            syncQuadrant();
            setOpen((v) => {
              if (v && Date.now() - hoverOpenedAtRef.current < 400) {
                return true;
              }
              if (v) {
                setHoveredId(null);
              }
              return !v;
            });
          }}
          aria-label={t("robotDock.toggleAria")}
          aria-expanded={open}
          aria-haspopup="menu"
          whileTap={isDragging ? undefined : { scale: 0.92 }}
          className={`group relative flex h-[74px] w-[68px] touch-none items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ios-tint)] ${
            isDragging ? "cursor-grabbing" : "cursor-grab"
          }`}
        >
          {/* Ground 3D Floating Soft Shadow */}
          <motion.div
            aria-hidden="true"
            animate={
              isDragging
                ? { scaleX: 0.65, opacity: 0.16 }
                : open
                  ? { scaleX: 0.88, opacity: 0.34 }
                  : { scaleX: [1, 0.84, 1], opacity: [0.34, 0.2, 0.34] }
            }
            transition={
              isDragging || open
                ? { duration: 0.2 }
                : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
            }
            className="pointer-events-none absolute bottom-0.5 left-1/2 h-2.5 w-11 -translate-x-1/2 rounded-full bg-[#0A2540]/45 blur-[4px] dark:bg-sky-400/35"
          />

          {/* Ambient Hover/Open/Drag 3D Halo Aura */}
          <motion.div
            aria-hidden="true"
            animate={{
              opacity: isDragging ? 0.85 : open ? 0.65 : 0.25,
              scale: isDragging ? 1.18 : open ? 1.12 : [0.96, 1.05, 0.96],
            }}
            transition={
              isDragging || open
                ? { duration: 0.2 }
                : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
            }
            className="pointer-events-none absolute inset-1 rounded-full bg-gradient-to-br from-sky-400/40 via-[#0A84FF]/30 to-[#5856D6]/35 blur-md"
          />

          {/* Floating 3D Robot Body SVG (mirrors horizontally when parked near left edge) */}
          <motion.div
            animate={
              isDragging
                ? { y: -7, rotate: 6, scale: 1.08 }
                : open
                  ? { y: -5, rotate: openRight ? 4 : -4, scale: 1.05 }
                  : { y: [0, -4.5, 0], rotate: 0, scale: 1 }
            }
            transition={
              isDragging || open
                ? { type: "spring", stiffness: 320, damping: 20 }
                : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
            }
            className="relative h-[74px] w-[74px] overflow-visible"
          >
            <div
              style={{
                transform: open && openRight ? "scaleX(-1)" : "scaleX(1)",
                transition: "transform 220ms ease",
              }}
              className="h-full w-full"
            >
              <svg
                viewBox="0 0 110 118"
                className="h-full w-full overflow-visible drop-shadow-[0_10px_14px_rgba(12,34,76,0.26)] dark:drop-shadow-[0_10px_16px_rgba(0,0,0,0.65)]"
                aria-hidden="true"
              >
                <defs>
                  {/* 3D Porcelain-White Ceramic Armor */}
                  <radialGradient
                    id={`armor-${svgUid}`}
                    cx="34%"
                    cy="24%"
                    r="74%"
                  >
                    <stop offset="0%" stopColor="#FFFFFF" />
                    <stop offset="52%" stopColor="#EDF3FC" />
                    <stop offset="84%" stopColor="#C8D6EC" />
                    <stop offset="100%" stopColor="#9DB2D4" />
                  </radialGradient>

                  {/* 3D Metallic Silver-Blue Joints */}
                  <linearGradient
                    id={`metal-${svgUid}`}
                    x1="0%"
                    y1="0%"
                    x2="100%"
                    y2="100%"
                  >
                    <stop offset="0%" stopColor="#E2ECFA" />
                    <stop offset="50%" stopColor="#8DA4C7" />
                    <stop offset="100%" stopColor="#52688C" />
                  </linearGradient>

                  {/* 3D Glossy Obsidian Visor */}
                  <linearGradient
                    id={`visor-${svgUid}`}
                    x1="18%"
                    y1="8%"
                    x2="82%"
                    y2="96%"
                  >
                    <stop offset="0%" stopColor="#1E3150" />
                    <stop offset="42%" stopColor="#0D172A" />
                    <stop offset="100%" stopColor="#060B16" />
                  </linearGradient>

                  {/* 3D Glowing Cyan-Sapphire Core */}
                  <radialGradient
                    id={`core-${svgUid}`}
                    cx="35%"
                    cy="30%"
                    r="70%"
                  >
                    <stop offset="0%" stopColor="#A5F3FC" />
                    <stop offset="45%" stopColor="#38BDF8" />
                    <stop offset="100%" stopColor="#0A84FF" />
                  </radialGradient>

                  {/* 3D Sapphire Accent Ear/Rim */}
                  <linearGradient
                    id={`accent-${svgUid}`}
                    x1="0%"
                    y1="0%"
                    x2="100%"
                    y2="100%"
                  >
                    <stop offset="0%" stopColor="#38BDF8" />
                    <stop offset="55%" stopColor="#0A84FF" />
                    <stop offset="100%" stopColor="#5856D6" />
                  </linearGradient>

                  {/* Glowing Palm Energy */}
                  <radialGradient
                    id={`palmGlow-${svgUid}`}
                    cx="50%"
                    cy="50%"
                    r="50%"
                  >
                    <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
                    <stop offset="45%" stopColor="#38BDF8" stopOpacity="0.9" />
                    <stop offset="100%" stopColor="#0A84FF" stopOpacity="0" />
                  </radialGradient>
                </defs>

                {/* === Articulated Left Arm + Open Palm === */}
                <motion.g
                  style={{ transformOrigin: "33px 73px" }}
                  animate={
                    open && !isDragging
                      ? openDown
                        ? { rotate: 16, x: -10, y: 4, scale: 1.06 }
                        : { rotate: 44, x: -12, y: -10, scale: 1.08 }
                      : { rotate: 0, x: 0, y: 0, scale: 1 }
                  }
                  transition={{ type: "spring", stiffness: 330, damping: 21 }}
                >
                  <circle
                    cx="31"
                    cy="73"
                    r="6.2"
                    fill={`url(#metal-${svgUid})`}
                  />
                  <path
                    d="M27 72 C19 74 14 82 16 90 C17.5 95.5 24 96.5 27.5 91.5 C30.5 87 31.5 81 33 76 Z"
                    fill={`url(#armor-${svgUid})`}
                    stroke="#9DB2D4"
                    strokeWidth="0.9"
                  />
                  <path
                    d="M25 75 C20.5 77 18.2 82.5 19.2 87"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="1.8"
                    strokeLinecap="round"
                    opacity="0.85"
                  />
                  <motion.g
                    style={{ transformOrigin: "19px 91px" }}
                    animate={
                      open && !isDragging
                        ? { rotate: openDown ? -18 : -58, scale: 1.15 }
                        : { rotate: 0, scale: 0.92 }
                    }
                    transition={{
                      type: "spring",
                      stiffness: 360,
                      damping: 22,
                    }}
                  >
                    <ellipse
                      cx="18"
                      cy="93"
                      rx="7.5"
                      ry="4.8"
                      fill={`url(#armor-${svgUid})`}
                      stroke="#8DA4C7"
                      strokeWidth="0.9"
                    />
                    <ellipse
                      cx="12"
                      cy="90"
                      rx="2.3"
                      ry="3.6"
                      transform="rotate(-24 12 90)"
                      fill={`url(#armor-${svgUid})`}
                    />
                    <ellipse
                      cx="24"
                      cy="90.5"
                      rx="2.1"
                      ry="3.2"
                      transform="rotate(24 24 90.5)"
                      fill={`url(#armor-${svgUid})`}
                    />
                    <ellipse
                      cx="18"
                      cy="92"
                      rx="4.2"
                      ry="2.2"
                      fill={`url(#core-${svgUid})`}
                    />
                    {open && !isDragging && (
                      <motion.circle
                        cx="18"
                        cy="88"
                        r="11"
                        fill={`url(#palmGlow-${svgUid})`}
                        initial={{ opacity: 0, scale: 0.5 }}
                        animate={{
                          opacity: [0.65, 1, 0.65],
                          scale: [0.95, 1.15, 0.95],
                        }}
                        transition={{
                          duration: 1.6,
                          repeat: Infinity,
                          ease: "easeInOut",
                        }}
                      />
                    )}
                  </motion.g>
                </motion.g>

                {/* === Right Resting Arm === */}
                <motion.g
                  style={{ transformOrigin: "77px 73px" }}
                  animate={
                    isDragging
                      ? { rotate: -22 }
                      : open
                        ? { rotate: -14 }
                        : { rotate: [0, 4, 0] }
                  }
                  transition={
                    isDragging || open
                      ? { type: "spring", stiffness: 300, damping: 22 }
                      : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
                  }
                >
                  <circle
                    cx="79"
                    cy="73"
                    r="6"
                    fill={`url(#metal-${svgUid})`}
                  />
                  <path
                    d="M83 72 C91 74 96 82 94 90 C92.5 95.5 86 96.5 82.5 91.5 C79.5 87 78.5 81 77 76 Z"
                    fill={`url(#armor-${svgUid})`}
                    stroke="#9DB2D4"
                    strokeWidth="0.9"
                  />
                  <path
                    d="M85 75 C89.2 77 91.2 82.5 90.2 87"
                    fill="none"
                    stroke="#FFFFFF"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    opacity="0.7"
                  />
                </motion.g>

                {/* === Floating Thruster Glow Underneath Torso === */}
                <ellipse
                  cx="55"
                  cy="104.5"
                  rx={isDragging ? "13" : "10"}
                  ry={isDragging ? "4.6" : "3.2"}
                  fill={`url(#core-${svgUid})`}
                  opacity={isDragging ? "1" : open ? "0.95" : "0.7"}
                />

                {/* === 3D Sculpted Rounded Torso Pod === */}
                <path
                  d="M35 67 C35 63 75 63 75 67 L77 83 C77 97 67 104 55 104 C43 104 33 97 33 83 Z"
                  fill={`url(#armor-${svgUid})`}
                  stroke="#A5B8D6"
                  strokeWidth="1"
                />
                <path
                  d="M39 71 C43 68 50 67.5 55 67.5"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  opacity="0.85"
                />
                <circle
                  cx="55"
                  cy="83"
                  r="9.5"
                  fill={`url(#metal-${svgUid})`}
                />
                <circle
                  cx="55"
                  cy="83"
                  r="7"
                  fill={`url(#accent-${svgUid})`}
                />
                <circle
                  cx="55"
                  cy="83"
                  r="4.5"
                  fill={`url(#core-${svgUid})`}
                />
                <circle
                  cx="53"
                  cy="81"
                  r="1.7"
                  fill="#FFFFFF"
                  opacity="0.9"
                />

                {/* === Neck Joint === */}
                <rect
                  x="46"
                  y="59"
                  width="18"
                  height="9"
                  rx="4.5"
                  fill={`url(#metal-${svgUid})`}
                />

                {/* === Springy Top Antenna + Glowing 3D Orb === */}
                <motion.g
                  style={{ transformOrigin: "55px 22px" }}
                  animate={
                    isDragging
                      ? { rotate: -14 }
                      : open
                        ? { rotate: [-8, 6, -4, 0] }
                        : { rotate: [-3, 3, -3] }
                  }
                  transition={
                    isDragging
                      ? { type: "spring", stiffness: 300, damping: 18 }
                      : open
                        ? { duration: 0.55 }
                        : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
                  }
                >
                  <line
                    x1="55"
                    y1="22"
                    x2="55"
                    y2="11"
                    stroke={`url(#metal-${svgUid})`}
                    strokeWidth="3.2"
                    strokeLinecap="round"
                  />
                  <circle
                    cx="55"
                    cy="8.5"
                    r="5.6"
                    fill={`url(#core-${svgUid})`}
                  />
                  <circle
                    cx="53.2"
                    cy="6.8"
                    r="1.9"
                    fill="#FFFFFF"
                    opacity="0.95"
                  />
                </motion.g>

                {/* === 3D Side Ear Pods === */}
                <rect
                  x="19"
                  y="33"
                  width="9"
                  height="18"
                  rx="4.5"
                  fill={`url(#accent-${svgUid})`}
                />
                <rect
                  x="82"
                  y="33"
                  width="9"
                  height="18"
                  rx="4.5"
                  fill={`url(#accent-${svgUid})`}
                />

                {/* === 3D Rounded Capsule Helmet Head === */}
                <rect
                  x="24"
                  y="20"
                  width="62"
                  height="44"
                  rx="22"
                  fill={`url(#armor-${svgUid})`}
                  stroke="#A5B8D6"
                  strokeWidth="1.1"
                />
                <path
                  d="M35 24.5 C43 22 57 22 66 24"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="3.2"
                  strokeLinecap="round"
                  opacity="0.92"
                />

                {/* === Glossy Obsidian Face Visor === */}
                <rect
                  x="30"
                  y="28"
                  width="50"
                  height="28"
                  rx="14"
                  fill={`url(#visor-${svgUid})`}
                  stroke="#334155"
                  strokeWidth="1"
                />
                <path
                  d="M36 32.5 C42 29.8 55 29.8 63 31.2"
                  fill="none"
                  stroke="#FFFFFF"
                  strokeWidth="2"
                  strokeLinecap="round"
                  opacity="0.28"
                />

                {/* === Expressive Glowing Neon-Cyan LED Eyes === */}
                {open || isDragging ? (
                  <g>
                    <motion.path
                      d="M39 43 Q44.5 36.5 50 43"
                      fill="none"
                      stroke="#67E8F9"
                      strokeWidth="3.4"
                      strokeLinecap="round"
                      initial={{ pathLength: 0.4, opacity: 0.7 }}
                      animate={{ pathLength: 1, opacity: 1 }}
                      transition={{ duration: 0.22 }}
                    />
                    <motion.path
                      d="M60 43 Q65.5 36.5 71 43"
                      fill="none"
                      stroke="#67E8F9"
                      strokeWidth="3.4"
                      strokeLinecap="round"
                      initial={{ pathLength: 0.4, opacity: 0.7 }}
                      animate={{ pathLength: 1, opacity: 1 }}
                      transition={{ duration: 0.22 }}
                    />
                    <ellipse
                      cx="38"
                      cy="47.5"
                      rx="3"
                      ry="1.6"
                      fill="#F472B6"
                      opacity="0.55"
                    />
                    <ellipse
                      cx="72"
                      cy="47.5"
                      rx="3"
                      ry="1.6"
                      fill="#F472B6"
                      opacity="0.55"
                    />
                  </g>
                ) : (
                  <motion.g
                    style={{ transformOrigin: "55px 42px" }}
                    animate={{ scaleY: [1, 1, 1, 0.1, 1, 1] }}
                    transition={{
                      duration: 4.2,
                      repeat: Infinity,
                      times: [0, 0.46, 0.86, 0.9, 0.94, 1],
                    }}
                  >
                    <rect
                      x="40"
                      y="36.5"
                      width="9"
                      height="11.5"
                      rx="4.5"
                      fill="#67E8F9"
                    />
                    <rect
                      x="61"
                      y="36.5"
                      width="9"
                      height="11.5"
                      rx="4.5"
                      fill="#67E8F9"
                    />
                    <circle cx="42.8" cy="39.5" r="1.8" fill="#FFFFFF" />
                    <circle cx="63.8" cy="39.5" r="1.8" fill="#FFFFFF" />
                  </motion.g>
                )}
              </svg>
            </div>
          </motion.div>
        </motion.button>
      </div>

      {/* Global Custom Push Message Modal */}
      <QuickPushModal
        open={pushModalOpen}
        initialChannelId={pushInitialChannelId}
        onClose={() => setPushModalOpen(false)}
      />
    </>
  );
}
