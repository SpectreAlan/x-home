"use client";

import React, { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { AnimatePresence, motion } from "framer-motion";
import {
  BellPlus,
  Globe,
  Lock,
  ShieldPlus,
  StickyNote,
} from "lucide-react";
import { useI18n } from "@/components/providers/I18nProvider";
import { useVault } from "@/components/providers/VaultProvider";
import type { TranslationKey } from "@/lib/i18n";

export type QuickCreateTarget = "notes" | "reminders" | "bookmarks" | "totp";
export const QUICK_CREATE_EVENT = "xhome:quick-create";

interface RadialActionItem {
  id: "lock" | QuickCreateTarget;
  labelKey: TranslationKey;
  icon: typeof Lock;
  /** Angle in degrees around the palm-cradled ring (-90 = top, clockwise) */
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
    orbShadow: "shadow-[0_8px_18px_-3px_rgba(10,132,255,0.58),inset_0_2px_3px_rgba(255,255,255,0.55),inset_0_-3px_6px_rgba(20,30,110,0.45)]",
    glowColor: "rgba(10, 132, 255, 0.55)",
  },
  {
    id: "notes",
    labelKey: "robotDock.newNote",
    icon: StickyNote,
    angleDeg: -18,
    orbGradient: "from-[#FFD60A] via-[#FF9500] to-[#FF5E00]",
    orbShadow: "shadow-[0_8px_18px_-3px_rgba(255,149,0,0.55),inset_0_2px_3px_rgba(255,255,255,0.55),inset_0_-3px_6px_rgba(140,55,0,0.4)]",
    glowColor: "rgba(255, 149, 0, 0.55)",
    route: "/notes",
  },
  {
    id: "reminders",
    labelKey: "robotDock.newReminder",
    icon: BellPlus,
    angleDeg: 54,
    orbGradient: "from-[#FF6B6B] via-[#FF3B30] to-[#C81E1E]",
    orbShadow: "shadow-[0_8px_18px_-3px_rgba(255,59,48,0.55),inset_0_2px_3px_rgba(255,255,255,0.52),inset_0_-3px_6px_rgba(120,10,20,0.45)]",
    glowColor: "rgba(255, 59, 48, 0.55)",
    route: "/reminders",
  },
  {
    id: "bookmarks",
    labelKey: "robotDock.newBookmark",
    icon: Globe,
    angleDeg: 126,
    orbGradient: "from-[#8E8CFF] via-[#5856D6] to-[#3B36B5]",
    orbShadow: "shadow-[0_8px_18px_-3px_rgba(88,86,214,0.55),inset_0_2px_3px_rgba(255,255,255,0.52),inset_0_-3px_6px_rgba(30,25,110,0.48)]",
    glowColor: "rgba(88, 86, 214, 0.55)",
    route: "/bookmarks",
  },
  {
    id: "totp",
    labelKey: "robotDock.newTotp",
    icon: ShieldPlus,
    angleDeg: 198,
    orbGradient: "from-[#40E0D0] via-[#00B8B0] to-[#007F79]",
    orbShadow: "shadow-[0_8px_18px_-3px_rgba(0,184,176,0.55),inset_0_2px_3px_rgba(255,255,255,0.52),inset_0_-3px_6px_rgba(0,75,72,0.45)]",
    glowColor: "rgba(0, 184, 176, 0.55)",
    route: "/totp",
  },
];

const RING_RADIUS_PX = 54;

/**
 * 3D 立体风格动画机器人快捷悬浮助手：
 * - 待机时在右下角轻盈悬浮呼吸 + 周期性眨眼 + 天线呼吸光晕；
 * - 鼠标移入或点击后，机器人开心抬眼并向左上伸出机械臂，手掌向上发出全息光束托举环形快捷菜单；
 * - 环形按钮默认仅展示 3D 图标，鼠标移入对应图标时浮现名称标签，点击直接执行锁屏或弹出对应新增弹窗。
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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const hoverOpenedAtRef = useRef<number>(0);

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

  const handlePointerEnter = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse") return;
      clearCloseTimer();
      setOpen((prev) => {
        if (!prev) {
          hoverOpenedAtRef.current = Date.now();
        }
        return true;
      });
    },
    [clearCloseTimer]
  );

  const handlePointerLeave = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.pointerType !== "mouse") return;
      scheduleClose();
    },
    [scheduleClose]
  );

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

  return (
    <div
      ref={containerRef}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      className="fixed bottom-24 right-4 z-40 select-none md:bottom-7 md:right-7"
    >
      {/* Invisible generous hover bridge connecting robot & palm-cradled ring when open */}
      {open && (
        <div
          aria-hidden="true"
          className="pointer-events-auto absolute -left-[168px] -top-[170px] h-[238px] w-[238px] rounded-full"
        />
      )}

      {/* Palm-Cradled Holographic Radial Menu */}
      <AnimatePresence>
        {open && (
          <motion.div
            initial={{ opacity: 0, scale: 0.35, x: 42, y: 46 }}
            animate={{ opacity: 1, scale: 1, x: 0, y: 0 }}
            exit={{ opacity: 0, scale: 0.35, x: 42, y: 46 }}
            transition={{ type: "spring", stiffness: 360, damping: 25 }}
            className="pointer-events-none absolute -left-[152px] -top-[160px] h-[168px] w-[168px]"
            role="menu"
            aria-label={t("robotDock.toggleAria")}
          >
            {/* Soft Holographic Projection Cone rising from Robot's Outstretched Palm */}
            <motion.svg
              viewBox="0 0 180 180"
              className="pointer-events-none absolute -bottom-7 -right-6 h-[196px] w-[196px] overflow-visible"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              aria-hidden="true"
            >
              <defs>
                <linearGradient
                  id={`holoBeam-${svgUid}`}
                  x1="150"
                  y1="166"
                  x2="78"
                  y2="78"
                  gradientUnits="userSpaceOnUse"
                >
                  <stop offset="0%" stopColor="#38BDF8" stopOpacity="0.48" />
                  <stop offset="55%" stopColor="#0A84FF" stopOpacity="0.16" />
                  <stop offset="100%" stopColor="#5856D6" stopOpacity="0" />
                </linearGradient>
              </defs>
              {/* Soft conical light beam emanating from palm into the floating ring */}
              <path
                d="M148 164 L42 108 L112 36 Z"
                fill={`url(#holoBeam-${svgUid})`}
              />
            </motion.svg>

            {/* 3D Frosted Circular Halo Ring cradled above the palm */}
            <div className="pointer-events-none absolute left-1/2 top-1/2 h-[118px] w-[118px] -translate-x-1/2 -translate-y-1/2">
              <div
                className="absolute inset-0 rounded-full border border-sky-400/35 bg-gradient-to-br from-white/55 via-sky-100/25 to-indigo-200/20 shadow-[0_12px_34px_rgba(10,132,255,0.22),inset_0_1px_2px_rgba(255,255,255,0.75)] backdrop-blur-md dark:border-sky-300/25 dark:from-slate-800/60 dark:via-sky-950/35 dark:to-indigo-950/35 dark:shadow-[0_12px_34px_rgba(10,132,255,0.32),inset_0_1px_2px_rgba(255,255,255,0.16)]"
              />
              {/* Subtle slow-orbiting holographic inner tech ring */}
              <motion.svg
                viewBox="0 0 120 120"
                className="absolute inset-0 h-full w-full"
                animate={{ rotate: 360 }}
                transition={{ duration: 18, repeat: Infinity, ease: "linear" }}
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

            {/* 5 Circularly-Arranged 3D Icon Orb Buttons */}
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
                    delay: idx * 0.032,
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
                      setHoveredId((curr) => (curr === item.id ? null : curr))
                    }
                    onFocus={() => setHoveredId(item.id)}
                    onBlur={() =>
                      setHoveredId((curr) => (curr === item.id ? null : curr))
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
                    <Icon className="relative z-10 h-[18px] w-[18px] drop-shadow-[0_1px_2px_rgba(0,0,0,0.3)]" strokeWidth={2.2} />
                  </motion.button>
                </motion.div>
              );
            })}
          </motion.div>
        )}
      </AnimatePresence>

      {/* 3D Animated Floating Robot Buddy Trigger Button */}
      <motion.button
        type="button"
        onClick={() => {
          clearCloseTimer();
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
        whileTap={{ scale: 0.92 }}
        className="group relative flex h-[74px] w-[68px] cursor-pointer items-center justify-center rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ios-tint)]"
      >
        {/* Ground 3D Floating Soft Shadow */}
        <motion.div
          aria-hidden="true"
          animate={
            open
              ? { scaleX: 0.88, opacity: 0.34 }
              : { scaleX: [1, 0.84, 1], opacity: [0.34, 0.2, 0.34] }
          }
          transition={
            open
              ? { duration: 0.25 }
              : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
          }
          className="pointer-events-none absolute bottom-0.5 left-1/2 h-2.5 w-11 -translate-x-1/2 rounded-full bg-[#0A2540]/45 blur-[4px] dark:bg-sky-400/35"
        />

        {/* Ambient Hover/Open 3D Halo Aura */}
        <motion.div
          aria-hidden="true"
          animate={{
            opacity: open ? 0.65 : 0.25,
            scale: open ? 1.12 : [0.96, 1.05, 0.96],
          }}
          transition={
            open
              ? { duration: 0.25 }
              : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
          }
          className="pointer-events-none absolute inset-1 rounded-full bg-gradient-to-br from-sky-400/40 via-[#0A84FF]/30 to-[#5856D6]/35 blur-md"
        />

        {/* Floating 3D Robot Body SVG */}
        <motion.div
          animate={
            open
              ? { y: -5, rotate: -4, scale: 1.05 }
              : { y: [0, -4.5, 0], rotate: 0, scale: 1 }
          }
          transition={
            open
              ? { type: "spring", stiffness: 320, damping: 20 }
              : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
          }
          className="relative h-[74px] w-[74px] overflow-visible"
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
              <radialGradient id={`palmGlow-${svgUid}`} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
                <stop offset="45%" stopColor="#38BDF8" stopOpacity="0.9" />
                <stop offset="100%" stopColor="#0A84FF" stopOpacity="0" />
              </radialGradient>
            </defs>

            {/* === Articulated Left Arm + Open Palm (extends up-left to cradle the radial ring!) === */}
            <motion.g
              style={{ transformOrigin: "33px 73px" }}
              animate={
                open
                  ? { rotate: 44, x: -12, y: -10, scale: 1.08 }
                  : { rotate: 0, x: 0, y: 0, scale: 1 }
              }
              transition={{ type: "spring", stiffness: 330, damping: 21 }}
            >
              {/* Shoulder Ball Joint */}
              <circle cx="31" cy="73" r="6.2" fill={`url(#metal-${svgUid})`} />
              {/* Upper & Lower Sculpted 3D Arm Capsule */}
              <path
                d="M27 72 C19 74 14 82 16 90 C17.5 95.5 24 96.5 27.5 91.5 C30.5 87 31.5 81 33 76 Z"
                fill={`url(#armor-${svgUid})`}
                stroke="#9DB2D4"
                strokeWidth="0.9"
              />
              {/* Specular Highlight on Arm */}
              <path
                d="M25 75 C20.5 77 18.2 82.5 19.2 87"
                fill="none"
                stroke="#FFFFFF"
                strokeWidth="1.8"
                strokeLinecap="round"
                opacity="0.85"
              />
              {/* Open Sculpted Mechanical Palm & Fingers */}
              <motion.g
                style={{ transformOrigin: "19px 91px" }}
                animate={open ? { rotate: -58, scale: 1.15 } : { rotate: 0, scale: 0.92 }}
                transition={{ type: "spring", stiffness: 360, damping: 22 }}
              >
                {/* Palm Cup */}
                <ellipse
                  cx="18"
                  cy="93"
                  rx="7.5"
                  ry="4.8"
                  fill={`url(#armor-${svgUid})`}
                  stroke="#8DA4C7"
                  strokeWidth="0.9"
                />
                {/* Cute 3D Thumb + Fingers Cupping Upward */}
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
                {/* Glowing Cyan Hologram Emitter Pad in Center of Palm */}
                <ellipse
                  cx="18"
                  cy="92"
                  rx="4.2"
                  ry="2.2"
                  fill={`url(#core-${svgUid})`}
                />
                {open && (
                  <motion.circle
                    cx="18"
                    cy="88"
                    r="11"
                    fill={`url(#palmGlow-${svgUid})`}
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: [0.65, 1, 0.65], scale: [0.95, 1.15, 0.95] }}
                    transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut" }}
                  />
                )}
              </motion.g>
            </motion.g>

            {/* === Right Resting Arm === */}
            <motion.g
              style={{ transformOrigin: "77px 73px" }}
              animate={open ? { rotate: -14 } : { rotate: [0, 4, 0] }}
              transition={
                open
                  ? { type: "spring", stiffness: 300, damping: 22 }
                  : { duration: 3.2, repeat: Infinity, ease: "easeInOut" }
              }
            >
              <circle cx="79" cy="73" r="6" fill={`url(#metal-${svgUid})`} />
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
              rx="10"
              ry="3.2"
              fill={`url(#core-${svgUid})`}
              opacity={open ? "0.95" : "0.7"}
            />

            {/* === 3D Sculpted Rounded Torso Pod === */}
            <path
              d="M35 67 C35 63 75 63 75 67 L77 83 C77 97 67 104 55 104 C43 104 33 97 33 83 Z"
              fill={`url(#armor-${svgUid})`}
              stroke="#A5B8D6"
              strokeWidth="1"
            />
            {/* Chest Glossy Rim Highlight */}
            <path
              d="M39 71 C43 68 50 67.5 55 67.5"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2.4"
              strokeLinecap="round"
              opacity="0.85"
            />
            {/* Metallic Chest Core Ring + Glowing xHome Sapphire Reactor */}
            <circle cx="55" cy="83" r="9.5" fill={`url(#metal-${svgUid})`} />
            <circle cx="55" cy="83" r="7" fill={`url(#accent-${svgUid})`} />
            <circle cx="55" cy="83" r="4.5" fill={`url(#core-${svgUid})`} />
            <circle cx="53" cy="81" r="1.7" fill="#FFFFFF" opacity="0.9" />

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
                open
                  ? { rotate: [-8, 6, -4, 0] }
                  : { rotate: [-3, 3, -3] }
              }
              transition={
                open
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
              <circle cx="53.2" cy="6.8" r="1.9" fill="#FFFFFF" opacity="0.95" />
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
            {/* Top-Left 3D Ceramic Specular Highlight */}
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
            {/* Curved Glass Visor Glare */}
            <path
              d="M36 32.5 C42 29.8 55 29.8 63 31.2"
              fill="none"
              stroke="#FFFFFF"
              strokeWidth="2"
              strokeLinecap="round"
              opacity="0.28"
            />

            {/* === Expressive Glowing Neon-Cyan LED Eyes === */}
            {open ? (
              /* Happy Curved Arc Eyes looking up-left toward the floating ring */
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
                {/* Cute subtle blush dots */}
                <ellipse cx="38" cy="47.5" rx="3" ry="1.6" fill="#F472B6" opacity="0.55" />
                <ellipse cx="72" cy="47.5" rx="3" ry="1.6" fill="#F472B6" opacity="0.55" />
              </g>
            ) : (
              /* Idle Glowing Rounded LED Eyes with Periodic Blink */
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
                {/* Specular Eye Catchlights */}
                <circle cx="42.8" cy="39.5" r="1.8" fill="#FFFFFF" />
                <circle cx="63.8" cy="39.5" r="1.8" fill="#FFFFFF" />
              </motion.g>
            )}
          </svg>
        </motion.div>
      </motion.button>
    </div>
  );
}
