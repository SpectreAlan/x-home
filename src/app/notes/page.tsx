"use client";

import React, { Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import { motion } from "framer-motion";
import {
  Copy,
  Pencil,
  Pin,
  Plus,
  Search,
  StickyNote,
  Trash2,
} from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { useToast } from "@/components/providers/ToastProvider";
import { useVault } from "@/components/providers/VaultProvider";
import { IosModal } from "@/components/ui/IosModal";
import { IosSwitch } from "@/components/ui/IosSwitch";
import { TtlBadge, TtlSelector } from "@/components/ui/TtlSelector";
import { computeExpiresAt, type TtlPreset } from "@/lib/ttl";
import type { DecryptedNote, NotePayload } from "@/lib/types";
import {
  createNote,
  deleteNote,
  fetchNotes,
  updateNote,
} from "@/lib/vault-service";

const COLOR_DOTS: { value: NotePayload["color"]; label: string; ring: string }[] = [
  { value: "default", label: "默认", ring: "bg-zinc-400" },
  { value: "orange", label: "暖橙", ring: "bg-[#FF9500]" },
  { value: "blue", label: "海蓝", ring: "bg-[#007AFF]" },
  { value: "green", label: "森绿", ring: "bg-[#34C759]" },
  { value: "purple", label: "暮紫", ring: "bg-[#AF52DE]" },
];

const ACCENT_BORDER: Record<string, string> = {
  default: "",
  orange: "border-l-4 border-l-[#FF9500]",
  blue: "border-l-4 border-l-[#007AFF]",
  green: "border-l-4 border-l-[#34C759]",
  purple: "border-l-4 border-l-[#AF52DE]",
};

function NotesContent() {
  const searchParams = useSearchParams();
  const { user, dek, isUnlocked } = useVault();
  const { showToast } = useToast();

  const [notes, setNotes] = useState<DecryptedNote[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [selectedTag, setSelectedTag] = useState<string>("全部");

  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<DecryptedNote | null>(null);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [tagsText, setTagsText] = useState("");
  const [color, setColor] = useState<NotePayload["color"]>("orange");
  const [isPinned, setIsPinned] = useState(false);
  const [ttlPreset, setTtlPreset] = useState<TtlPreset>("permanent");
  const [customDate, setCustomDate] = useState("");
  const [saving, setSaving] = useState(false);

  const loadNotes = useCallback(async () => {
    if (!dek) return;
    setLoading(true);
    try {
      const list = await fetchNotes(dek, user?.id);
      setNotes(list);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "加载便签失败", "error");
    } finally {
      setLoading(false);
    }
  }, [dek, user?.id, showToast]);

  useEffect(() => {
    if (isUnlocked) loadNotes();
  }, [isUnlocked, loadNotes]);

  const openCreateModal = useCallback(() => {
    setEditing(null);
    setTitle("");
    setContent("");
    setTagsText("");
    setColor("orange");
    setIsPinned(false);
    setTtlPreset("permanent");
    setCustomDate("");
    setModalOpen(true);
  }, []);

  useEffect(() => {
    if (searchParams.get("new") === "1" && isUnlocked) {
      openCreateModal();
    }
  }, [searchParams, isUnlocked, openCreateModal]);

  const openEditModal = (note: DecryptedNote) => {
    setEditing(note);
    setTitle(note.data.title);
    setContent(note.data.content);
    setTagsText(note.data.tags.join(", "));
    setColor(note.data.color || "default");
    setIsPinned(note.isPinned);
    if (note.expiresAt) {
      setTtlPreset("custom");
      const localDt = new Date(
        new Date(note.expiresAt).getTime() -
          new Date().getTimezoneOffset() * 60000
      )
        .toISOString()
        .slice(0, 16);
      setCustomDate(localDt);
    } else {
      setTtlPreset("permanent");
      setCustomDate("");
    }
    setModalOpen(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dek) return;
    if (!title.trim() && !content.trim()) {
      showToast("请填写便签标题或内容", "error");
      return;
    }

    const expiresAt = computeExpiresAt(
      ttlPreset,
      customDate ? new Date(customDate).toISOString() : null
    );
    if (ttlPreset === "custom" && (!expiresAt || new Date(expiresAt) <= new Date())) {
      showToast("自定义销毁时间必须晚于当前时间", "error");
      return;
    }

    const payload: NotePayload = {
      title: title.trim() || "未命名便签",
      content: content.trim(),
      tags: tagsText
        .split(/[,，\s]+/)
        .map((t) => t.trim())
        .filter(Boolean),
      color,
    };

    setSaving(true);
    try {
      if (editing) {
        const updated = await updateNote(dek, editing.id, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setNotes((prev) =>
          prev.map((n) => (n.id === editing.id ? updated : n))
        );
        showToast("便签已加密更新", "success");
      } else {
        const created = await createNote(dek, payload, {
          isPinned,
          expiresAt,
          ownerUserId: user?.id,
        });
        setNotes((prev) => [created, ...prev]);
        showToast("便签已加密保存", "success");
      }
      setModalOpen(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : "保存失败", "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (note: DecryptedNote) => {
    if (!dek) return;
    try {
      const updated = await updateNote(dek, note.id, note.data, {
        isPinned: !note.isPinned,
        expiresAt: note.expiresAt,
        ownerUserId: user?.id,
      });
      setNotes((prev) => prev.map((n) => (n.id === note.id ? updated : n)));
      showToast(
        updated.isPinned ? "已置顶到首页常用区" : "已取消置顶",
        "info"
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : "操作失败", "error");
    }
  };

  const handleDelete = async (note: DecryptedNote) => {
    if (!window.confirm(`确定永久删除便签「${note.data.title}」吗？`)) return;
    try {
      await deleteNote(note.id);
      setNotes((prev) => prev.filter((n) => n.id !== note.id));
      showToast("便签已删除", "success");
    } catch (err) {
      showToast(err instanceof Error ? err.message : "删除失败", "error");
    }
  };

  const allTags = useMemo(() => {
    const set = new Set<string>();
    notes.forEach((n) => n.data.tags.forEach((t) => set.add(t)));
    return ["全部", ...Array.from(set)];
  }, [notes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return notes
      .filter((n) => {
        if (selectedTag !== "全部" && !n.data.tags.includes(selectedTag)) {
          return false;
        }
        if (!q) return true;
        return (
          n.data.title.toLowerCase().includes(q) ||
          n.data.content.toLowerCase().includes(q) ||
          n.data.tags.some((t) => t.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => Number(b.isPinned) - Number(a.isPinned));
  }, [notes, query, selectedTag]);

  return (
    <AppShell>
      <div className="space-y-5">
        <header className="flex items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">
              工作便签
            </h1>
            <p className="mt-0.5 text-xs text-[var(--ios-subtext)]">
              所有内容本地 AES-256-GCM 加密后入库 · 共 {notes.length} 条
            </p>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="ios-btn-primary inline-flex items-center gap-1.5 rounded-full px-4 py-2.5 text-sm font-semibold"
          >
            <Plus className="h-4 w-4" />
            新建便签
          </button>
        </header>

        <div className="space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--ios-subtext)]" />
            <input
              type="search"
              aria-label="搜索便签"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索便签标题、正文或标签..."
              className="ios-input w-full rounded-2xl py-3 pl-10 pr-4 text-sm"
            />
          </div>

          {allTags.length > 1 && (
            <div className="flex flex-wrap gap-1.5">
              {allTags.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => setSelectedTag(tag)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    selectedTag === tag
                      ? "bg-[#FF9500] text-white"
                      : "bg-zinc-500/12 text-[var(--ios-text)] hover:bg-zinc-500/20"
                  }`}
                >
                  {tag}
                </button>
              ))}
            </div>
          )}
        </div>

        {loading ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {[1, 2, 3].map((i) => (
              <div
                key={i}
                className="ios-card h-44 animate-pulse rounded-[22px]"
              />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          notes.length === 0 ? (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <StickyNote className="mb-3 h-10 w-10 text-[#FF9500]/60" />
              <p className="text-sm font-semibold">暂无便签记录</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                点击右上角「新建便签」，随时安全记录工作备忘
              </p>
            </div>
          ) : (
            <div className="ios-card flex flex-col items-center justify-center rounded-[24px] py-14 text-center">
              <Search className="mb-3 h-10 w-10 text-[#FF9500]/60" />
              <p className="text-sm font-semibold">未找到匹配的便签</p>
              <p className="mt-1 text-xs text-[var(--ios-subtext)]">
                当前搜索或标签筛选条件下没有符合的便签记录
              </p>
              <button
                type="button"
                onClick={() => {
                  setQuery("");
                  setSelectedTag("全部");
                }}
                className="mt-4 rounded-full bg-zinc-500/12 px-4 py-2 text-xs font-semibold text-[var(--ios-text)] transition hover:bg-zinc-500/20"
              >
                清除搜索与筛选
              </button>
            </div>
          )
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {filtered.map((note) => (
              <motion.article
                key={note.id}
                layout
                className={`ios-card flex flex-col justify-between rounded-[22px] p-4 ${
                  ACCENT_BORDER[note.data.color || "default"] || ""
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="line-clamp-1 text-[16px] font-bold">
                      {note.data.title}
                    </h3>
                    <button
                      type="button"
                      onClick={() => handleTogglePin(note)}
                      title={note.isPinned ? "取消常用置顶" : "置顶到常用区"}
                      aria-label={note.isPinned ? "取消常用置顶" : "置顶到常用区"}
                      className={`shrink-0 rounded-full p-1.5 transition ${
                        note.isPinned
                          ? "bg-[#FF9500]/15 text-[#FF9500]"
                          : "text-[var(--ios-subtext)] hover:bg-zinc-500/12"
                      }`}
                    >
                      <Pin className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <p className="mt-2 line-clamp-5 whitespace-pre-wrap text-sm leading-relaxed text-[var(--ios-subtext)]">
                    {note.data.content || "（空白便签）"}
                  </p>

                  <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    {note.data.tags.map((t) => (
                      <span
                        key={t}
                        className="rounded-full bg-zinc-500/10 px-2 py-0.5 text-[11px] font-medium text-[var(--ios-subtext)]"
                      >
                        #{t}
                      </span>
                    ))}
                    <TtlBadge expiresAt={note.expiresAt} />
                  </div>
                </div>

                <div className="mt-4 flex items-center justify-between border-t border-[var(--ios-border)] pt-3">
                  <span className="text-[11px] text-[var(--ios-subtext)]">
                    {new Date(note.updatedAt).toLocaleString("zh-CN", {
                      month: "2-digit",
                      day: "2-digit",
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={async () => {
                        await navigator.clipboard.writeText(note.data.content);
                        showToast("已复制便签内容", "success");
                      }}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-text)]"
                      title="复制内容"
                      aria-label={`复制便签 ${note.data.title}`}
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => openEditModal(note)}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-zinc-500/12 hover:text-[var(--ios-tint)]"
                      title="编辑"
                      aria-label={`编辑便签 ${note.data.title}`}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(note)}
                      className="rounded-lg p-1.5 text-[var(--ios-subtext)] transition hover:bg-[#FF3B30]/12 hover:text-[#FF3B30]"
                      title="删除"
                      aria-label={`删除便签 ${note.data.title}`}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              </motion.article>
            ))}
          </div>
        )}
      </div>

      <IosModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? "编辑便签" : "新建便签"}
        subtitle="提交前将在本地使用你的个人密钥加密"
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div>
            <label
              htmlFor="note-title"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              标题
            </label>
            <input
              id="note-title"
              name="title"
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：服务器部署命令 / 本周待办"
              className="ios-input w-full rounded-2xl px-4 py-3 text-sm"
            />
          </div>

          <div>
            <label
              htmlFor="note-content"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              内容
            </label>
            <textarea
              id="note-content"
              name="content"
              rows={6}
              value={content}
              onChange={(e) => setContent(e.target.value)}
              placeholder="随时记录工作便签、代码片段或临时信息..."
              className="ios-input w-full resize-none rounded-2xl px-4 py-3 text-sm leading-relaxed"
            />
          </div>

          <div>
            <label
              htmlFor="note-tags"
              className="mb-1 block text-xs font-medium text-[var(--ios-subtext)]"
            >
              标签（用空格或逗号分隔）
            </label>
            <input
              id="note-tags"
              name="tags"
              type="text"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
              placeholder="工作, 备忘, 运维"
              className="ios-input w-full rounded-2xl px-4 py-2.5 text-sm"
            />
          </div>

          <div className="flex items-center justify-between rounded-2xl bg-zinc-500/8 px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-xs font-medium text-[var(--ios-subtext)]">
                色标
              </span>
              <div className="flex gap-2">
                {COLOR_DOTS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setColor(c.value)}
                    title={c.label}
                    aria-label={`选择色标：${c.label}`}
                    className={`h-5 w-5 rounded-full ${c.ring} transition ${
                      color === c.value
                        ? "scale-110 ring-2 ring-[var(--ios-text)] ring-offset-2 ring-offset-[var(--ios-surface)]"
                        : "opacity-55 hover:opacity-90"
                    }`}
                  />
                ))}
              </div>
            </div>

            <div className="flex items-center gap-2.5">
              <span className="text-xs font-medium">常用置顶</span>
              <IosSwitch
                ariaLabel="常用置顶"
                checked={isPinned}
                onChange={setIsPinned}
              />
            </div>
          </div>

          <TtlSelector
            preset={ttlPreset}
            customDate={customDate}
            onPresetChange={setTtlPreset}
            onCustomDateChange={setCustomDate}
          />

          <div className="flex gap-2.5 pt-2">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className="flex-1 rounded-2xl bg-zinc-500/12 py-3 text-sm font-semibold transition hover:bg-zinc-500/20"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={saving}
              className="ios-btn-primary flex-1 rounded-2xl py-3 text-sm font-semibold"
            >
              {saving ? "加密保存中..." : "加密保存"}
            </button>
          </div>
        </form>
      </IosModal>
    </AppShell>
  );
}

export default function NotesPage() {
  return (
    <Suspense fallback={null}>
      <NotesContent />
    </Suspense>
  );
}
