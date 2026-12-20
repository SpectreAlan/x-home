"use client";

import React from "react";
import { motion } from "framer-motion";

interface IosSwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  ariaLabel?: string;
  id?: string;
}

export function IosSwitch({
  checked,
  onChange,
  disabled,
  ariaLabel,
  id,
}: IosSwitchProps) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={ariaLabel}
      disabled={disabled}
      onClick={() => !disabled && onChange(!checked)}
      className={`relative inline-flex h-[30px] w-[50px] shrink-0 cursor-pointer items-center rounded-full p-[2px] transition-colors duration-200 ${
        checked ? "bg-[#34C759]" : "bg-zinc-300 dark:bg-zinc-600"
      } ${disabled ? "cursor-not-allowed opacity-50" : ""}`}
    >
      <motion.span
        layout
        transition={{ type: "spring", stiffness: 520, damping: 32 }}
        className={`block h-[26px] w-[26px] rounded-full bg-white shadow-md ${
          checked ? "ml-auto" : "ml-0"
        }`}
      />
    </button>
  );
}
