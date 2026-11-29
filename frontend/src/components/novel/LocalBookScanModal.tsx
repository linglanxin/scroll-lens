import { useEffect, useMemo, useRef, useState } from "react";
import {
  BookOpen,
  Check,
  FolderOpen,
  FolderSearch,
  Loader2,
  RefreshCw,
  Search,
  Upload,
  X,
} from "lucide-react";
import { getStoredToken } from "../../api/client";
import { useAppStore } from "../../stores/appStore";
import type { AndroidScanEvent, ScannedLocalBook } from "../../types/api";
import { getFileExtension, isSupportedNovelFile } from "../common/fileFormats";

const TINY_TEXT_BYTES = 20 * 1024;
const TINY_FILTER_EXTS = new Set(["txt", "md", "markdown", "html", "htm", "zip"]);

function cleanTitleFromFileName(fileName: string): string {
  const withoutExt = fileName.replace(/\.[^/.]+$/, "");
  return withoutExt
    .replace(/[\[(【（](?:精校|校对|全本|完本|完整版|未删节|txt|epub)[^\]\)】）]*[\])】）]/gi, "")
    .trim() || withoutExt;
}

function formatFileSize(bytes: number): string {
  if (bytes <= 0) return "未知大小";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LocalBookScanModal() {
  const {
    books,
    localScanModalOpen,
    closeLocalScanModal,
    uploadBook,
    refreshBooks,
    setMode,
    setMobileView,
  } = useAppStore();

  const hasAndroidScanner = Boolean(window.ScrollLensApp?.scanLocalBooks);
  const dirInputRef = useRef<HTMLInputElement>(null);

  const [scanning, setScanning] = useState(false);
  const [importing, setImporting] = useState(false);
  const [folderLabel, setFolderLabel] = useState<string>("");
  const [items, setItems] = useState<ScannedLocalBook[]>([]);
  const [selectedIds, setSelectedIds] = useState<Record<string, boolean>>({});
  const [hideTinyText, setHideTinyText] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [progressText, setProgressText] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const existingTitleSet = useMemo(
    () => new Set(books.map((b) => b.title.trim().toLowerCase())),
    [books]
  );

  // Set webkitdirectory attribute cleanly without React JSX TS warning
  useEffect(() => {
    const el = dirInputRef.current;
    if (el) {
      el.setAttribute("webkitdirectory", "");
      el.setAttribute("directory", "");
    }
  }, [localScanModalOpen]);

  // Listen to native Android SAF scanner & uploader events
  useEffect(() => {
    if (!localScanModalOpen) return;

    window.__scrollLensLocalScanEvent = (ev: AndroidScanEvent) => {
      if (ev.type === "scan_started") {
        setScanning(true);
        setErrorMsg(null);
        setStatusMsg(null);
      } else if (ev.type === "scan_cancelled") {
        setScanning(false);
      } else if (ev.type === "scan_error") {
        setScanning(false);
        setImporting(false);
        setErrorMsg(ev.message || "扫描目录失败");
      } else if (ev.type === "scan_result") {
        setScanning(false);
        setFolderLabel(ev.folderName || "已授权书库目录");
        const mapped: ScannedLocalBook[] = ev.items.map((it) => ({
          id: it.uri,
          uri: it.uri,
          name: it.name,
          title: it.title || cleanTitleFromFileName(it.name),
          ext: it.ext,
          sizeBytes: it.sizeBytes,
          lastModified: it.lastModified,
          relativePath: it.relativePath,
        }));
        setItems(mapped);
        const initSelected: Record<string, boolean> = {};
        const titles = new Set(useAppStore.getState().books.map((b) => b.title.trim().toLowerCase()));
        for (const item of mapped) {
          const isExisting = titles.has(item.title.trim().toLowerCase());
          const isTiny =
            TINY_FILTER_EXTS.has(item.ext.toLowerCase()) && item.sizeBytes > 0 && item.sizeBytes < TINY_TEXT_BYTES;
          if (!isExisting && !isTiny) {
            initSelected[item.id] = true;
          }
        }
        setSelectedIds(initSelected);
        setStatusMsg(`共识别到 ${mapped.length} 本电子书（已自动过滤重复与碎片）`);
      } else if (ev.type === "import_progress") {
        setImporting(true);
        setProgressText(`正在导入 (${ev.current}/${ev.total})：${ev.name}`);
      } else if (ev.type === "import_done") {
        setImporting(false);
        setProgressText(null);
        if (ev.imported > 0) {
          void refreshBooks();
        }
        if (ev.failed > 0) {
          setErrorMsg(`部分文件导入失败：${ev.errors.slice(0, 2).join("；")}`);
        }
        setStatusMsg(
          `批量导入完成：成功 ${ev.imported} 本${ev.failed > 0 ? `，失败 ${ev.failed} 本` : ""}`
        );
        if (ev.imported > 0 && ev.failed === 0) {
          setMode("novel");
          setMobileView("workspace");
          closeLocalScanModal();
        }
      }
    };

    return () => {
      delete window.__scrollLensLocalScanEvent;
    };
  }, [localScanModalOpen, refreshBooks, setMode, setMobileView, closeLocalScanModal]);

  // Reset modal & auto-scan saved Android folder on open
  useEffect(() => {
    if (!localScanModalOpen) return;
    setErrorMsg(null);
    setStatusMsg(null);
    setProgressText(null);
    setSearchQuery("");

    if (hasAndroidScanner && window.ScrollLensApp?.hasSavedScanFolder?.()) {
      setScanning(true);
      window.ScrollLensApp?.scanLocalBooks?.(false);
    }
  }, [localScanModalOpen, hasAndroidScanner]);

  function handleWebDirectoryFiles(fileList: FileList | null) {
    if (!fileList || fileList.length === 0) return;
    setErrorMsg(null);
    const files = Array.from(fileList).filter((f) => isSupportedNovelFile(f.name));
    const firstRel = (files[0] as File & { webkitRelativePath?: string })?.webkitRelativePath || "";
    const rootFolder = firstRel.includes("/") ? firstRel.split("/")[0] : "本地文件夹";
    setFolderLabel(rootFolder);

    const mapped: ScannedLocalBook[] = files
      .map((f, idx) => {
        const ext = getFileExtension(f.name).replace(/^\./, "").toLowerCase();
        const rel = (f as File & { webkitRelativePath?: string })?.webkitRelativePath || f.name;
        return {
          id: `${rel}::${f.size}::${idx}`,
          file: f,
          name: f.name,
          title: cleanTitleFromFileName(f.name),
          ext,
          sizeBytes: f.size,
          lastModified: f.lastModified,
          relativePath: rel,
        };
      })
      .sort((a, b) => b.lastModified - a.lastModified);

    setItems(mapped);
    const initSelected: Record<string, boolean> = {};
    for (const item of mapped) {
      const isExisting = existingTitleSet.has(item.title.trim().toLowerCase());
      const isTiny =
        TINY_FILTER_EXTS.has(item.ext) && item.sizeBytes > 0 && item.sizeBytes < TINY_TEXT_BYTES;
      if (!isExisting && !isTiny) {
        initSelected[item.id] = true;
      }
    }
    setSelectedIds(initSelected);
    setStatusMsg(`已识别 ${mapped.length} 本电子书`);
  }

  const visibleItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return items.filter((item) => {
      if (
        hideTinyText &&
        TINY_FILTER_EXTS.has(item.ext.toLowerCase()) &&
        item.sizeBytes > 0 &&
        item.sizeBytes < TINY_TEXT_BYTES
      ) {
        return false;
      }
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q)
      );
    });
  }, [items, hideTinyText, searchQuery]);

  const selectedVisible = useMemo(
    () => visibleItems.filter((item) => Boolean(selectedIds[item.id])),
    [visibleItems, selectedIds]
  );

  function toggleAllUnimported() {
    const unimported = visibleItems.filter(
      (it) => !existingTitleSet.has(it.title.trim().toLowerCase())
    );
    const allChecked =
      unimported.length > 0 && unimported.every((it) => Boolean(selectedIds[it.id]));
    const next = { ...selectedIds };
    for (const it of unimported) {
      next[it.id] = !allChecked;
    }
    setSelectedIds(next);
  }

  async function handleBatchImport() {
    if (importing || selectedVisible.length === 0) return;

    if (hasAndroidScanner) {
      const token = getStoredToken();
      if (!token) {
        setErrorMsg("登录态已过期，请重新登录");
        return;
      }
      const payload = selectedVisible
        .filter((it) => Boolean(it.uri))
        .map((it) => ({ uri: it.uri, name: it.name }));
      if (payload.length === 0) return;
      setImporting(true);
      setErrorMsg(null);
      window.ScrollLensApp?.importScannedBooks?.(JSON.stringify(payload), token);
      return;
    }

    // Web directory upload
    setImporting(true);
    setErrorMsg(null);
    let ok = 0;
    let fail = 0;
    for (let i = 0; i < selectedVisible.length; i++) {
      const item = selectedVisible[i];
      if (!item.file) continue;
      setProgressText(`正在导入 (${i + 1}/${selectedVisible.length})：${item.title}`);
      try {
        await uploadBook(item.file);
        ok += 1;
      } catch {
        fail += 1;
      }
    }
    setImporting(false);
    setProgressText(null);
    setStatusMsg(`批量导入完成：成功 ${ok} 本${fail > 0 ? `，失败 ${fail} 本` : ""}`);
    if (ok > 0 && fail === 0) {
      closeLocalScanModal();
    }
  }

  if (!localScanModalOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4">
      <input
        ref={dirInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={(e) => {
          handleWebDirectoryFiles(e.target.files);
          e.target.value = "";
        }}
      />

      <div className="sl-animate-pop flex max-h-[90dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-line-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-4 py-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <FolderSearch className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-ink">自动扫描本地书</h2>
              <p className="truncate text-[11px] text-ink-muted">
                {folderLabel
                  ? `当前目录：${folderLabel}`
                  : hasAndroidScanner
                    ? "授权小说文件夹（如 Download / Books），后续可一键自动扫书"
                    : "选择电脑上的小说文件夹，自动识别电子书并去重批量入库"}
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={importing}
            onClick={closeLocalScanModal}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-hover hover:text-ink disabled:opacity-40"
            aria-label="关闭扫描窗口"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-elevated/50 px-4 py-2.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {hasAndroidScanner ? (
              <>
                <button
                  type="button"
                  disabled={scanning || importing}
                  onClick={() => window.ScrollLensApp?.scanLocalBooks?.(true)}
                  className="sl-btn inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink hover:border-accent disabled:opacity-50"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-accent" />
                  <span>{folderLabel ? "更换目录" : "选择小说文件夹"}</span>
                </button>
                {folderLabel && (
                  <button
                    type="button"
                    disabled={scanning || importing}
                    onClick={() => {
                      setScanning(true);
                      window.ScrollLensApp?.scanLocalBooks?.(false);
                    }}
                    className="sl-btn inline-flex h-8 items-center gap-1.5 rounded-lg border border-line bg-surface px-3 text-xs font-medium text-ink-secondary hover:text-ink disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin text-accent" : ""}`} />
                    <span>重新扫描</span>
                  </button>
                )}
              </>
            ) : (
              <button
                type="button"
                disabled={scanning || importing}
                onClick={() => dirInputRef.current?.click()}
                className="sl-btn inline-flex h-8 items-center gap-1.5 rounded-lg bg-accent-soft px-3 text-xs font-medium text-accent hover:bg-accent hover:text-accent-fg disabled:opacity-50"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>{items.length > 0 ? "重选扫描文件夹" : "选择文件夹开始扫描"}</span>
              </button>
            )}
          </div>

          <label className="flex items-center gap-1.5 text-[11px] text-ink-secondary cursor-pointer select-none">
            <input
              type="checkbox"
              checked={hideTinyText}
              onChange={(e) => setHideTinyText(e.target.checked)}
              className="accent-accent"
            />
            <span>过滤 &lt;20KB 碎片文本</span>
          </label>
        </div>

        {/* Status / Search strip */}
        {items.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2 shrink-0">
            <div className="relative flex-1 min-w-[160px]">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-muted" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="筛选识别出的书名或文件名..."
                className="h-8 w-full rounded-lg border border-line bg-elevated pl-8 pr-3 text-xs text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
              />
            </div>
            <button
              type="button"
              onClick={toggleAllUnimported}
              className="h-8 rounded-lg border border-line bg-elevated px-2.5 text-[11px] font-medium text-ink-secondary hover:text-ink"
            >
              全选 / 反选未导入
            </button>
          </div>
        )}

        {/* Messages */}
        {(statusMsg || errorMsg || progressText) && (
          <div className="space-y-1 px-4 pt-2.5 shrink-0">
            {progressText && (
              <div className="flex items-center gap-2 rounded-xl border border-accent/30 bg-accent-soft/60 px-3 py-2 text-xs text-ink">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-accent shrink-0" />
                <span className="truncate">{progressText}</span>
              </div>
            )}
            {statusMsg && !progressText && (
              <div className="rounded-xl border border-line bg-elevated px-3 py-1.5 text-[11px] text-ink-secondary">
                {statusMsg}
              </div>
            )}
            {errorMsg && (
              <div className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
                {errorMsg}
              </div>
            )}
          </div>
        )}

        {/* Scanned Books List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-1.5">
          {scanning ? (
            <div className="flex flex-col items-center justify-center py-12 text-xs text-ink-muted gap-2">
              <Loader2 className="h-6 w-6 animate-spin text-accent" />
              <span>正在深度扫描目录并识别电子书...</span>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-line bg-elevated/40 px-5 py-10 text-center">
              <BookOpen className="h-7 w-7 text-ink-muted" />
              <p className="mt-2.5 text-xs font-medium text-ink-secondary">
                {items.length === 0
                  ? hasAndroidScanner
                    ? "点击上方「选择小说文件夹」，授权一次即可自动识别内部电子书"
                    : "点击上方「选择文件夹开始扫描」，自动扫描本地书库"
                  : "当前筛选条件下暂无匹配书籍"}
              </p>
              <p className="mt-1 text-[11px] text-ink-muted">
                支持 TXT / EPUB / MOBI / AZW3 / FB2 / PDF / DOCX / MD / HTML / ZIP
              </p>
            </div>
          ) : (
            visibleItems.map((item) => {
              const isExisting = existingTitleSet.has(item.title.trim().toLowerCase());
              const checked = Boolean(selectedIds[item.id]);
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={importing}
                  onClick={() =>
                    setSelectedIds((prev) => ({ ...prev, [item.id]: !checked }))
                  }
                  className={`flex w-full items-center gap-3 rounded-xl border px-3 py-2.5 text-left transition ${
                    checked
                      ? "border-accent/60 bg-accent-soft/35"
                      : "border-line bg-elevated/35 hover:border-line-strong"
                  }`}
                >
                  <span
                    className={`inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border text-xs ${
                      checked
                        ? "border-accent bg-accent text-accent-fg"
                        : "border-line-strong bg-surface text-transparent"
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-xs font-semibold text-ink">
                        {item.title}
                      </span>
                      <span className="shrink-0 rounded bg-elevated px-1.5 py-0.5 font-mono text-[10px] uppercase text-ink-secondary border border-line">
                        {item.ext || "file"}
                      </span>
                      {isExisting && (
                        <span className="shrink-0 rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success">
                          已在书架
                        </span>
                      )}
                    </div>
                    <div className="sl-num mt-0.5 truncate text-[11px] text-ink-muted">
                      {formatFileSize(item.sizeBytes)}
                      {item.relativePath ? ` · ${item.relativePath}` : ` · ${item.name}`}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-3 shrink-0 bg-surface">
          <span className="sl-num text-xs text-ink-secondary">
            已选中 <span className="font-semibold text-ink">{selectedVisible.length}</span> 本
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={importing}
              onClick={closeLocalScanModal}
              className="h-9 rounded-xl border border-line bg-elevated px-4 text-xs font-medium text-ink-secondary hover:text-ink disabled:opacity-40"
            >
              关闭
            </button>
            <button
              type="button"
              disabled={importing || selectedVisible.length === 0}
              onClick={() => void handleBatchImport()}
              className="sl-btn inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-medium text-accent-fg disabled:opacity-45"
            >
              {importing ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              <span>
                {importing
                  ? "批量导入中..."
                  : `批量导入选中 (${selectedVisible.length})`}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
