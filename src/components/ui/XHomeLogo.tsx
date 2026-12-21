"use client";

import React, { useId } from "react";
import { Lock } from "lucide-react";

export function XHomeLogo({
  size = 40,
  className = "",
  showLockBadge = false,
}: {
  size?: number;
  className?: string;
  showLockBadge?: boolean;
}) {
  const uid = useId().replace(/:/g, "");
  const bgId = `xh-bg-${uid}`;
  const glowId = `xh-glow-${uid}`;
  const houseId = `xh-house-${uid}`;
  const strokeId = `xh-stroke-${uid}`;
  const x1Id = `xh-x1-${uid}`;
  const x2Id = `xh-x2-${uid}`;

  return (
    <div
      className={`relative inline-flex shrink-0 select-none items-center justify-center ${className}`}
      style={{ width: size, height: size }}
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 512 512"
        fill="none"
        width={size}
        height={size}
        aria-hidden="true"
        className="drop-shadow-[0_6px_16px_rgba(78,91,242,0.32)]"
      >
        <defs>
          <linearGradient
            id={bgId}
            x1="36"
            y1="24"
            x2="476"
            y2="488"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#1E9BFF" />
            <stop offset="48%" stopColor="#4E5BF2" />
            <stop offset="100%" stopColor="#9B4DFF" />
          </linearGradient>
          <radialGradient
            id={glowId}
            cx="0"
            cy="0"
            r="1"
            gradientUnits="userSpaceOnUse"
            gradientTransform="translate(132 96) rotate(48) scale(360 320)"
          >
            <stop offset="0%" stopColor="#8CE0FF" stopOpacity="0.58" />
            <stop offset="55%" stopColor="#5AC8FA" stopOpacity="0.12" />
            <stop offset="100%" stopColor="#5AC8FA" stopOpacity="0" />
          </radialGradient>
          <linearGradient
            id={houseId}
            x1="256"
            y1="126"
            x2="256"
            y2="404"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.34" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.12" />
          </linearGradient>
          <linearGradient
            id={strokeId}
            x1="256"
            y1="120"
            x2="256"
            y2="406"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.82" />
            <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.22" />
          </linearGradient>
          <linearGradient
            id={x1Id}
            x1="184"
            y1="224"
            x2="328"
            y2="352"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#E5F1FF" />
          </linearGradient>
          <linearGradient
            id={x2Id}
            x1="328"
            y1="224"
            x2="184"
            y2="352"
            gradientUnits="userSpaceOnUse"
          >
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="100%" stopColor="#D6E6FF" stopOpacity="0.92" />
          </linearGradient>
        </defs>

        {/* iOS Squircle Base */}
        <rect width="512" height="512" rx="118" fill={`url(#${bgId})`} />
        <rect width="512" height="512" rx="118" fill={`url(#${glowId})`} />
        <rect
          x="6"
          y="6"
          width="500"
          height="500"
          rx="112"
          stroke="#FFFFFF"
          strokeOpacity="0.24"
          strokeWidth="5"
        />

        {/* Frosted Glass Home Body */}
        <path
          d="M256 126L392 234V366C392 387 375 404 354 404H158C137 404 120 387 120 366V234L256 126Z"
          fill={`url(#${houseId})`}
          stroke={`url(#${strokeId})`}
          strokeWidth="7"
          strokeLinejoin="round"
        />

        {/* Crisp Pitched Roof (Home) */}
        <path
          d="M96 238L240.5 121.5C249.6 114.2 262.4 114.2 271.5 121.5L416 238"
          stroke="#FFFFFF"
          strokeWidth="34"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Bold Interlocking X (xHome) */}
        <path
          d="M198 238L314 344"
          stroke={`url(#${x1Id})`}
          strokeWidth="36"
          strokeLinecap="round"
        />
        <path
          d="M314 238L198 344"
          stroke={`url(#${x2Id})`}
          strokeWidth="36"
          strokeLinecap="round"
        />

        {/* Center Vault Jewel */}
        <circle cx="256" cy="291" r="14" fill="#FFFFFF" />
        <circle cx="256" cy="291" r="6" fill="#4E5BF2" />
      </svg>

      {showLockBadge && (
        <span className="absolute -bottom-1 -right-1 flex h-6 w-6 items-center justify-center rounded-full bg-white text-[#4E5BF2] shadow-md ring-2 ring-white/90 dark:bg-[#1C1C1E] dark:text-[#64D2FF] dark:ring-[#1C1C1E]">
          <Lock className="h-3.5 w-3.5" strokeWidth={2.5} />
        </span>
      )}
    </div>
  );
}

export function XHomeWordmark({ className = "text-[17px]" }: { className?: string }) {
  return (
    <span className={`font-bold tracking-tight ${className}`}>
      <span className="bg-gradient-to-r from-[#0A84FF] via-[#5856D6] to-[#AF52DE] bg-clip-text text-transparent">
        x
      </span>
      <span>Home</span>
    </span>
  );
}
