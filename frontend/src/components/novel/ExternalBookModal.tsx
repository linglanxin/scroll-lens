import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, ClipboardPaste, Link2, Loader2, Sparkles, X } from "lucide-react";
import { booksApi } from "../../api/books";
import { useAppStore } from "../../stores/appStore";

type PlatformType = "fanqie" | "qidian" | "other";

const PLATFORM_OPTIONS: Array<{ id: PlatformType; label: string }> = [
  { id: "fanqie", label: "番茄小说" },
  { id: "qidian", label: "起点中文网" },
  { id: "other", label: "其他外站 / 书名" },
];

export function ExternalBookModal() {
  const {
    externalBookModalOpen,
    externalBookPrefill,
    closeExternalBookModal,
    createExternalBook,
    uploading,
  } = useAppStore();

  const [shareInput, setShareInput] = useState("");
  const [parsing, setParsing] = useState(false);
  const [parseNote, setParseNote] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [platform, setPlatform] = useState<PlatformType>("fanqie");
  const [title, setTitle] = useState("");
  const [author, setAuthor] = useState("");
  const [sourceUrl, setSourceUrl] = useState("");
  const [synopsis, setSynopsis] = useState("");
  const [readProgressCh, setReadProgressCh] = useState<number>(0);
  const [totalChapters, setTotalChapters] = useState<number>(0);
  const [coverUrlRemote, setCoverUrlRemote] = useState("");

  async function runPreview(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed) return;
    setParsing(true);
    setErrorMsg(null);
    setParseNote(null);
    try {
      const res = await booksApi.previewExternal(trimmed);
      setPlatform(res.source_platform || "other");
      if (res.title) setTitle(res.title);
      if (res.author) setAuthor(res.author);
      if (res.source_url) setSourceUrl(res.source_url);
      if (res.synopsis) setSynopsis(res.synopsis);
      if (res.total_chapters > 0) setTotalChapters(res.total_chapters);
      if (res.read_progress_ch > 0) setReadProgressCh(res.read_progress_ch);
      if (res.cover_url_remote) setCoverUrlRemote(res.cover_url_remote);
      setParseNote(
        res.note ||
          (res.fetched_remote
            ? "已从公开页面自动识别书籍基础信息，请确认当前已读章节后加入书架。"
            : "已从输入内容提取信息，如有缺漏可手动补充。")
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "识别失败，请检查输入内容或直接手动填写");
    } finally {
      setParsing(false);
    }
  }

  useEffect(() => {
    if (!externalBookModalOpen) return;
    setErrorMsg(null);
    setParseNote(null);
    setTitle("");
    setAuthor("");
    setSourceUrl("");
    setSynopsis("");
    setReadProgressCh(0);
    setTotalChapters(0);
    setCoverUrlRemote("");
    setPlatform("fanqie");
    setShareInput(externalBookPrefill);

    if (externalBookPrefill.trim()) {
      void runPreview(externalBookPrefill);
    }
  }, [externalBookModalOpen, externalBookPrefill]);

  if (!externalBookModalOpen) return null;

  async function handlePasteClipboard() {
    setErrorMsg(null);
    let clipText = "";
    try {
      const bridgeText = window.ScrollLensApp?.readClipboardText?.();
      if (bridgeText) {
        clipText = bridgeText;
      } else if (navigator.clipboard?.readText) {
        clipText = await navigator.clipboard.readText();
      }
    } catch {
      // ignore permission denial
    }
    const trimmed = clipText.trim();
    if (!trimmed) {
      setErrorMsg("剪贴板为空，或浏览器未授予剪贴板读取权限，请直接粘贴到上方输入框。");
      return;
    }
    setShareInput(trimmed);
    void runPreview(trimmed);
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!title.trim()) {
      setErrorMsg("请先填写或识别书名");
      return;
    }
    setErrorMsg(null);
    try {
      await createExternalBook({
        title: title.trim(),
        author: author.trim(),
        source_platform: platform,
        source_url: sourceUrl.trim(),
        synopsis: synopsis.trim(),
        total_chapters: Math.max(totalChapters, readProgressCh, 0),
        read_progress_ch: Math.max(readProgressCh, 0),
        cover_url_remote: coverUrlRemote.trim() || null,
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "加入书架失败");
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/50 p-0 sm:p-4">
      <div className="sl-animate-pop flex max-h-[92dvh] w-full max-w-lg flex-col overflow-hidden rounded-t-2xl sm:rounded-2xl border border-line-strong bg-surface shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-line px-4 py-3">
          <div className="flex items-center gap-2">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Link2 className="h-4 w-4" />
            </span>
            <div>
              <h2 className="text-sm font-semibold text-ink">
                外部链接导入（番茄 / 起点）
              </h2>
              <p className="text-[11px] text-ink-muted">
                合规识别分享口令与公开元数据，免下载开启伴读与截图提问
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={closeExternalBookModal}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-ink-muted hover:bg-hover hover:text-ink"
            aria-label="关闭弹窗"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={(e) => void handleSubmit(e)} className="flex-1 overflow-y-auto p-4 space-y-3.5">
          <div>
            <label className="block text-xs font-medium text-ink-secondary">
              粘贴番茄 / 起点分享文本、链接，或直接输入书名
            </label>
            <textarea
              rows={3}
              value={shareInput}
              onChange={(e) => setShareInput(e.target.value)}
              placeholder="例如：我在番茄小说看《十日终焉》，看到第128章 https://fanqienovel.com/page/..."
              className="mt-1.5 w-full rounded-xl border border-line bg-elevated px-3 py-2 text-xs leading-relaxed text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-ink-muted">
                不抓取付费正文，仅识别公开书名/简介与进度锁
              </span>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  disabled={parsing}
                  onClick={() => void handlePasteClipboard()}
                  className="sl-btn inline-flex h-8 items-center gap-1 rounded-lg border border-line bg-elevated px-2.5 text-xs font-medium text-ink-secondary hover:border-line-strong hover:text-ink disabled:opacity-45"
                >
                  <ClipboardPaste className="h-3.5 w-3.5" />
                  <span>粘贴剪贴板</span>
                </button>
                <button
                  type="button"
                  disabled={parsing || !shareInput.trim()}
                  onClick={() => void runPreview(shareInput)}
                  className="sl-btn inline-flex h-8 items-center gap-1.5 rounded-lg border border-accent/40 bg-accent-soft px-3 text-xs font-medium text-accent hover:bg-accent hover:text-accent-fg disabled:opacity-45"
                >
                  {parsing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>{parsing ? "识别中..." : "识别链接 / 口令"}</span>
                </button>
              </div>
            </div>
          </div>

          {parseNote && (
            <div className="rounded-xl border border-accent/30 bg-accent-soft/45 px-3 py-2 text-[11px] leading-relaxed text-ink">
              {parseNote}
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
              {errorMsg}
            </div>
          )}

          {/* Platform selector + Cover thumbnail preview */}
          <div className="flex items-start gap-3">
            {coverUrlRemote && (
              <img
                src={coverUrlRemote}
                alt={title || "封面预览"}
                className="h-20 w-14 shrink-0 rounded-lg border border-line object-cover bg-elevated"
                onError={() => setCoverUrlRemote("")}
              />
            )}
            <div className="min-w-0 flex-1 space-y-2.5">
              <div>
                <span className="block text-[11px] font-medium text-ink-secondary">
                  来源平台
                </span>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  {PLATFORM_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setPlatform(opt.id)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-medium transition ${
                        platform === opt.id
                          ? "border-accent bg-accent-soft text-accent"
                          : "border-line bg-elevated text-ink-secondary hover:text-ink"
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-medium text-ink-secondary">
                  书名 *
                </label>
                <input
                  type="text"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="请输入书名"
                  className="mt-1 h-9 w-full rounded-xl border border-line bg-elevated px-3 text-xs text-ink focus:border-accent focus:outline-none"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-medium text-ink-secondary">
                作者（可选）
              </label>
              <input
                type="text"
                value={author}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="作者名"
                className="mt-1 h-9 w-full rounded-xl border border-line bg-elevated px-3 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>

            <div>
              <label className="block text-[11px] font-medium text-ink-secondary">
                当前已读到第几章（防剧透锁）
              </label>
              <input
                type="number"
                min={0}
                value={readProgressCh}
                onChange={(e) => setReadProgressCh(Math.max(0, Number(e.target.value) || 0))}
                className="sl-num mt-1 h-9 w-full rounded-xl border border-line bg-elevated px-3 text-xs text-ink focus:border-accent focus:outline-none"
              />
            </div>
          </div>

          <div>
            <label className="block text-[11px] font-medium text-ink-secondary">
              作品简介 / 记忆锚点（可选，帮助伴读更快对齐世界观）
            </label>
            <textarea
              rows={2}
              value={synopsis}
              onChange={(e) => setSynopsis(e.target.value)}
              placeholder="自动识别或粘贴简介..."
              className="mt-1 w-full rounded-xl border border-line bg-elevated px-3 py-2 text-xs leading-relaxed text-ink placeholder:text-ink-muted focus:border-accent focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={closeExternalBookModal}
              className="h-9 rounded-xl border border-line bg-elevated px-4 text-xs font-medium text-ink-secondary hover:text-ink"
            >
              取消
            </button>
            <button
              type="submit"
              disabled={uploading || !title.trim()}
              className="sl-btn inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-4 text-xs font-medium text-accent-fg disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <BookOpen className="h-3.5 w-3.5" />
              )}
              <span>{uploading ? "创建中..." : "加入书架并开始伴读"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
