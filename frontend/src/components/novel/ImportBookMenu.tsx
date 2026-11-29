import { useEffect, useRef, useState } from "react";
import { ChevronDown, FolderSearch, Link2, Plus, Upload } from "lucide-react";
import { useAppStore } from "../../stores/appStore";

interface ImportBookMenuProps {
  variant?: "sidebar" | "mobile-header" | "cta" | "compact";
  align?: "left" | "right";
  disabled?: boolean;
  uploading?: boolean;
  label?: string;
  onSelectAutoScan?: () => void;
  onSelectLocal: () => void;
  onSelectExternal: () => void;
}

export function ImportBookMenu({
  variant = "sidebar",
  align = "right",
  disabled = false,
  uploading = false,
  label,
  onSelectAutoScan,
  onSelectLocal,
  onSelectExternal,
}: ImportBookMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const openLocalScanModal = useAppStore((s) => s.openLocalScanModal);

  useEffect(() => {
    if (!open) return;
    function onOutside(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setOpen(false);
    }
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const btnText = uploading ? "解析中..." : (label ?? "导入小说");

  const buttonClass =
    variant === "mobile-header"
      ? "inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-xs font-medium text-accent-fg disabled:opacity-50"
      : variant === "cta"
        ? "sl-btn inline-flex h-10 items-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-medium text-accent-fg disabled:opacity-50"
        : variant === "compact"
          ? "sl-btn inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
          : "sl-btn flex h-8 items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-medium text-accent-fg disabled:opacity-50";

  return (
    <div ref={wrapRef} className="relative inline-block">
      <button
        type="button"
        disabled={disabled || uploading}
        onClick={() => setOpen((v) => !v)}
        className={buttonClass}
        aria-expanded={open}
        aria-haspopup="menu"
      >
        {variant === "mobile-header" ? (
          <Plus className="h-4 w-4 shrink-0" />
        ) : (
          <Upload className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{btnText}</span>
        <ChevronDown
          className={`h-3 w-3 shrink-0 transition-transform ${
            open ? "rotate-180" : ""
          }`}
        />
      </button>

      {open && (
        <div
          role="menu"
          className={`sl-animate-pop absolute top-full mt-1.5 z-50 w-64 rounded-2xl border border-line-strong bg-surface p-1.5 shadow-xl ${
            align === "left" ? "left-0" : "right-0"
          }`}
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              if (onSelectAutoScan) {
                onSelectAutoScan();
              } else {
                openLocalScanModal();
              }
            }}
            className="flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-hover"
          >
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <FolderSearch className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-ink">
                自动扫描本地书
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
                扫描指定书库目录，自动识别电子书并去重批量导入
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSelectLocal();
            }}
            className="mt-0.5 flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-hover"
          >
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-line bg-elevated text-accent">
              <Upload className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-ink">选择本地文件</span>
              <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
                手动选取 TXT / EPUB / MOBI / PDF 等，开启全文核验
              </span>
            </span>
          </button>

          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setOpen(false);
              onSelectExternal();
            }}
            className="mt-0.5 flex w-full items-start gap-2.5 rounded-xl px-2.5 py-2.5 text-left transition hover:bg-hover"
          >
            <span className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-line bg-elevated text-accent">
              <Link2 className="h-4 w-4" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-xs font-semibold text-ink">
                外部链接（番茄 / 起点）
              </span>
              <span className="mt-0.5 block text-[11px] leading-snug text-ink-muted">
                粘贴分享口令、链接或书名，免下载伴读与截图提问
              </span>
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
