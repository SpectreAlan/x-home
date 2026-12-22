"use client";

import { useCallback, useState } from "react";

/**
 * 表单字段校验错误高亮 Hook：
 * - 校验失败时标记对应字段，配合 `.ios-input-error` 呈现红色边框持续闪烁；
 * - 若用户是在输入框内按回车触发的提交，自动失焦使红框闪烁立即显现；
 * - 输入框再次获取焦点（`onFocus`）时清除该字段错误态，恢复原本样式。
 */
export function useFieldErrors<T extends string = string>() {
  const [invalidFields, setInvalidFields] = useState<Set<T>>(() => new Set());

  const markInvalid = useCallback((fields: T | T[]) => {
    const list = Array.isArray(fields) ? fields : [fields];
    if (
      typeof document !== "undefined" &&
      document.activeElement instanceof HTMLElement &&
      ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)
    ) {
      document.activeElement.blur();
    }
    setInvalidFields(new Set(list));
  }, []);

  const clearFieldError = useCallback((field: T) => {
    setInvalidFields((prev) => {
      if (!prev.has(field)) return prev;
      const next = new Set(prev);
      next.delete(field);
      return next;
    });
  }, []);

  const clearAllErrors = useCallback(() => {
    setInvalidFields((prev) => (prev.size === 0 ? prev : new Set()));
  }, []);

  const fieldErrorClass = useCallback(
    (field: T) => (invalidFields.has(field) ? "ios-input-error" : ""),
    [invalidFields]
  );

  return {
    invalidFields,
    markInvalid,
    clearFieldError,
    clearAllErrors,
    fieldErrorClass,
  };
}
