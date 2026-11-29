import { create } from "zustand";
import { booksApi } from "../api/books";
import { documentsApi } from "../api/documents";
import { providersApi } from "../api/providers";
import type {
  AppMode,
  Book,
  ChatImageAttachment,
  DocumentItem,
  ExternalBookCreatePayload,
  IncomingSharePayload,
  NovelScenario,
  NovelWorkspaceTab,
  ProviderItem,
  ProviderPreset,
} from "../types/api";

export type RightPanelTab = "volumes" | "reader" | "aliases" | "wiki";
export type ActiveView = "workspace" | "settings";
export type MobileView = "shelf" | "workspace";
export type ThemeMode = "light" | "dark";

const THEME_KEY = "scroll_lens_theme";

function loadInitialTheme(): ThemeMode {
  const saved = localStorage.getItem(THEME_KEY);
  const theme: ThemeMode = saved === "dark" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  window.ScrollLensApp?.setSystemTheme?.(theme === "dark");
  return theme;
}

function getInitialRightPanelOpen(): boolean {
  return typeof window !== "undefined" ? window.innerWidth >= 1024 : false;
}

interface AppState {
  mode: AppMode;
  activeView: ActiveView;
  mobileView: MobileView;
  theme: ThemeMode;
  mobileSidebarOpen: boolean;
  rightPanelOpen: boolean;
  rightPanelTab: RightPanelTab;
  novelTab: NovelWorkspaceTab;
  novelScenario: NovelScenario;
  activeCardId: number | null;
  pendingCardQuery: string | null;
  pendingChatDraft: string | null;

  books: Book[];
  docs: DocumentItem[];
  providers: ProviderItem[];
  presets: ProviderPreset[];

  selectedBookId: number | null;
  selectedDocId: number | null;
  selectedProviderId: number | null;

  loadingBooks: boolean;
  loadingDocs: boolean;
  uploading: boolean;
  actionError: string | null;
  externalBookModalOpen: boolean;
  externalBookPrefill: string;
  localScanModalOpen: boolean;
  clipboardBookHint: string | null;
  pendingChatImages: ChatImageAttachment[];

  setMode: (mode: AppMode) => void;
  setActiveView: (view: ActiveView) => void;
  setMobileView: (view: MobileView) => void;
  toggleTheme: () => void;
  setMobileSidebarOpen: (open: boolean) => void;
  setRightPanelOpen: (open: boolean) => void;
  setRightPanelTab: (tab: RightPanelTab) => void;
  setNovelTab: (tab: NovelWorkspaceTab) => void;
  setNovelScenario: (scenario: NovelScenario) => void;
  openCardInGallery: (cardId: number | null) => void;
  openCardGeneratorWithQuery: (query: string) => void;
  clearPendingCardQuery: () => void;
  requestNovelQuestion: (draft: string, scenario?: NovelScenario) => void;
  clearPendingChatDraft: () => void;
  openExternalBookModal: (prefill?: string) => void;
  closeExternalBookModal: () => void;
  openLocalScanModal: () => void;
  closeLocalScanModal: () => void;
  setClipboardBookHint: (text: string | null) => void;
  dismissClipboardBookHint: () => void;
  addPendingChatImage: (img: ChatImageAttachment) => void;
  removePendingChatImage: (id: string) => void;
  clearPendingChatImages: () => void;
  handleIncomingShare: (payload: IncomingSharePayload) => void;
  selectBook: (bookId: number | null) => void;
  selectDoc: (docId: number | null) => void;
  selectProvider: (providerId: number | null) => void;
  clearActionError: () => void;

  loadAll: () => Promise<void>;
  refreshBooks: () => Promise<void>;
  refreshDocs: () => Promise<void>;
  refreshProviders: () => Promise<void>;

  uploadBook: (file: File, title?: string, author?: string) => Promise<Book>;
  createExternalBook: (payload: ExternalBookCreatePayload) => Promise<Book>;
  appendBook: (bookId: number, file: File) => Promise<{ appended_chapters: number }>;
  deleteBook: (bookId: number) => Promise<void>;
  updateReadProgress: (bookId: number, chapterNum: number) => Promise<void>;

  uploadDoc: (file: File) => Promise<DocumentItem>;
  deleteDoc: (docId: number) => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => ({
  mode: "novel",
  activeView: "workspace",
  mobileView: "shelf",
  theme: loadInitialTheme(),
  mobileSidebarOpen: false,
  rightPanelOpen: getInitialRightPanelOpen(),
  rightPanelTab: "volumes",
  novelTab: "chat",
  novelScenario: "verify",
  activeCardId: null,
  pendingCardQuery: null,
  pendingChatDraft: null,

  books: [],
  docs: [],
  providers: [],
  presets: [],

  selectedBookId: null,
  selectedDocId: null,
  selectedProviderId: null,

  loadingBooks: false,
  loadingDocs: false,
  uploading: false,
  actionError: null,
  externalBookModalOpen: false,
  externalBookPrefill: "",
  localScanModalOpen: false,
  clipboardBookHint: null,
  pendingChatImages: [],

  setMode: (mode) => set({ mode, mobileSidebarOpen: false }),
  setActiveView: (activeView) => set({ activeView, mobileSidebarOpen: false }),
  setMobileView: (mobileView) =>
    set({
      mobileView,
      mobileSidebarOpen: false,
      ...(mobileView === "shelf" && typeof window !== "undefined" && window.innerWidth < 1024
        ? { rightPanelOpen: false }
        : {}),
    }),
  toggleTheme: () => {
    const next: ThemeMode = get().theme === "light" ? "dark" : "light";
    localStorage.setItem(THEME_KEY, next);
    document.documentElement.dataset.theme = next;
    window.ScrollLensApp?.setSystemTheme?.(next === "dark");
    set({ theme: next });
  },
  setMobileSidebarOpen: (mobileSidebarOpen) => set({ mobileSidebarOpen }),
  setRightPanelOpen: (rightPanelOpen) => set({ rightPanelOpen }),
  setRightPanelTab: (rightPanelTab) => set({ rightPanelTab, rightPanelOpen: true }),
  setNovelTab: (novelTab) => set({ novelTab }),
  setNovelScenario: (novelScenario) => set({ novelScenario }),
  openCardInGallery: (activeCardId) =>
    set({ mode: "novel", novelTab: "cards", activeCardId }),
  openCardGeneratorWithQuery: (query) =>
    set({
      mode: "novel",
      novelTab: "cards",
      activeCardId: null,
      pendingCardQuery: query.trim(),
    }),
  clearPendingCardQuery: () => set({ pendingCardQuery: null }),
  requestNovelQuestion: (draft, scenario) =>
    set((s) => ({
      mode: "novel",
      novelTab: "chat",
      pendingChatDraft: draft,
      novelScenario: scenario ?? s.novelScenario,
    })),
  clearPendingChatDraft: () => set({ pendingChatDraft: null }),
  openExternalBookModal: (prefill = "") =>
    set({
      externalBookModalOpen: true,
      externalBookPrefill: prefill,
      mobileSidebarOpen: false,
    }),
  closeExternalBookModal: () =>
    set({ externalBookModalOpen: false, externalBookPrefill: "" }),
  openLocalScanModal: () =>
    set({ localScanModalOpen: true, mobileSidebarOpen: false }),
  closeLocalScanModal: () => set({ localScanModalOpen: false }),
  setClipboardBookHint: (clipboardBookHint) => set({ clipboardBookHint }),
  dismissClipboardBookHint: () => set({ clipboardBookHint: null }),
  addPendingChatImage: (img) =>
    set((s) => ({
      pendingChatImages: [...s.pendingChatImages.slice(-2), img],
    })),
  removePendingChatImage: (id) =>
    set((s) => ({
      pendingChatImages: s.pendingChatImages.filter((item) => item.id !== id),
    })),
  clearPendingChatImages: () => set({ pendingChatImages: [] }),
  handleIncomingShare: (payload) => {
    const books = get().books;
    const rawText = (payload.text ?? "").trim();
    const urlMatch = rawText.match(/https?:\/\/[^\s<>\"'\]）)]+/i);
    const sharedUrl = urlMatch ? urlMatch[0].replace(/[.,;!?，。；！？]+$/, "") : "";
    const titleMatch = rawText.match(/《([^》]{1,80})》/);
    const sharedTitle = titleMatch ? titleMatch[1].trim() : "";

    const matchedBook = books.find(
      (b) =>
        (sharedUrl && b.source_url && b.source_url === sharedUrl) ||
        (sharedTitle && b.title === sharedTitle)
    );

    if (payload.type === "image" && payload.imageBase64) {
      const mime =
        payload.mimeType === "image/png" || payload.mimeType === "image/webp"
          ? payload.mimeType
          : "image/jpeg";
      const attachment: ChatImageAttachment = {
        id: `share-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        data_base64: payload.imageBase64,
        mime_type: mime,
        previewUrl: `data:${mime};base64,${payload.imageBase64}`,
        name: "阅读截图",
      };
      set((s) => ({
        mode: "novel",
        activeView: "workspace",
        mobileView: "workspace",
        novelTab: "chat",
        mobileSidebarOpen: false,
        pendingChatImages: [...s.pendingChatImages.slice(-2), attachment],
        ...(matchedBook ? { selectedBookId: matchedBook.id } : {}),
        ...(rawText ? { pendingChatDraft: rawText } : {}),
      }));
      return;
    }

    if (matchedBook) {
      const strippedExcerpt = sharedUrl
        ? rawText.replace(sharedUrl, "").trim()
        : rawText;
      set({
        mode: "novel",
        activeView: "workspace",
        mobileView: "workspace",
        novelTab: "chat",
        mobileSidebarOpen: false,
        selectedBookId: matchedBook.id,
        ...(strippedExcerpt && strippedExcerpt !== `《${matchedBook.title}》`
          ? { pendingChatDraft: `结合这段分享内容帮我分析：\n${strippedExcerpt}` }
          : {}),
      });
      return;
    }

    if (rawText) {
      set({
        mode: "novel",
        activeView: "workspace",
        mobileView: "workspace",
        mobileSidebarOpen: false,
        externalBookModalOpen: true,
        externalBookPrefill: rawText,
      });
    }
  },
  selectBook: (selectedBookId) =>
    set({
      selectedBookId,
      mobileSidebarOpen: false,
      activeCardId: null,
      pendingCardQuery: null,
    }),
  selectDoc: (selectedDocId) => set({ selectedDocId, mobileSidebarOpen: false }),
  selectProvider: (selectedProviderId) => set({ selectedProviderId }),
  clearActionError: () => set({ actionError: null }),

  loadAll: async () => {
    await Promise.all([
      get().refreshBooks(),
      get().refreshDocs(),
      get().refreshProviders(),
      providersApi
        .presets()
        .then((presets) => set({ presets }))
        .catch(() => {}),
    ]);
  },

  refreshBooks: async () => {
    set({ loadingBooks: true });
    try {
      const books = await booksApi.list();
      const curId = get().selectedBookId;
      const nextId =
        curId && books.some((b) => b.id === curId) ? curId : (books[0]?.id ?? null);
      set({ books, selectedBookId: nextId, loadingBooks: false });
    } catch (err) {
      set({
        loadingBooks: false,
        actionError: err instanceof Error ? err.message : "加载书架失败",
      });
    }
  },

  refreshDocs: async () => {
    set({ loadingDocs: true });
    try {
      const docs = await documentsApi.list();
      const curId = get().selectedDocId;
      const nextId =
        curId && docs.some((d) => d.id === curId) ? curId : (docs[0]?.id ?? null);
      set({ docs, selectedDocId: nextId, loadingDocs: false });
    } catch (err) {
      set({
        loadingDocs: false,
        actionError: err instanceof Error ? err.message : "加载文档列表失败",
      });
    }
  },

  refreshProviders: async () => {
    try {
      const providers = await providersApi.list();
      const cur = get().selectedProviderId;
      const valid = cur && providers.some((p) => p.id === cur);
      const def = providers.find((p) => p.is_default) ?? providers[0];
      set({
        providers,
        selectedProviderId: valid ? cur : (def?.id ?? null),
      });
    } catch {
      // non-fatal
    }
  },

  uploadBook: async (file, title, author) => {
    set({ uploading: true, actionError: null });
    try {
      const book = await booksApi.upload(file, title, author);
      await get().refreshBooks();
      set({ selectedBookId: book.id, mobileView: "workspace", uploading: false });
      return book;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "上传书籍失败";
      set({ uploading: false, actionError: msg });
      throw err;
    }
  },

  createExternalBook: async (payload) => {
    set({ uploading: true, actionError: null });
    try {
      const book = await booksApi.createExternal(payload);
      await get().refreshBooks();
      set({
        selectedBookId: book.id,
        mode: "novel",
        activeView: "workspace",
        mobileView: "workspace",
        novelTab: "chat",
        externalBookModalOpen: false,
        externalBookPrefill: "",
        uploading: false,
      });
      return book;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "添加外部书籍失败";
      set({ uploading: false, actionError: msg });
      throw err;
    }
  },

  appendBook: async (bookId, file) => {
    set({ uploading: true, actionError: null });
    try {
      const res = await booksApi.append(bookId, file);
      await get().refreshBooks();
      set({ uploading: false });
      return { appended_chapters: res.appended_chapters };
    } catch (err) {
      const msg = err instanceof Error ? err.message : "追更追加失败";
      set({ uploading: false, actionError: msg });
      throw err;
    }
  },

  deleteBook: async (bookId) => {
    try {
      await booksApi.delete(bookId);
      await get().refreshBooks();
    } catch (err) {
      set({ actionError: err instanceof Error ? err.message : "删除失败" });
    }
  },

  updateReadProgress: async (bookId, chapterNum) => {
    try {
      const updated = await booksApi.updateSettings(bookId, {
        read_progress_ch: chapterNum,
      });
      set((s) => ({
        books: s.books.map((b) => (b.id === bookId ? updated : b)),
      }));
    } catch (err) {
      set({ actionError: err instanceof Error ? err.message : "更新阅读进度失败" });
    }
  },

  uploadDoc: async (file) => {
    set({ uploading: true, actionError: null });
    try {
      const doc = await documentsApi.upload(file);
      await get().refreshDocs();
      set({ selectedDocId: doc.id, uploading: false });
      return doc;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "上传文档失败";
      set({ uploading: false, actionError: msg });
      throw err;
    }
  },

  deleteDoc: async (docId) => {
    try {
      await documentsApi.delete(docId);
      await get().refreshDocs();
    } catch (err) {
      set({ actionError: err instanceof Error ? err.message : "删除文档失败" });
    }
  },
}));
