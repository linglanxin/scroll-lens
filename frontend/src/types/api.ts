export type UserRole = "admin" | "user";
export type AppMode = "novel" | "document";
export type NovelScenario = "verify" | "recap" | "discuss";
export type NovelWorkspaceTab = "chat" | "cards" | "reader";
export type NovelCardType = "character" | "faction" | "item" | "world";
export type ProtocolType = "openai_compat" | "anthropic" | "gemini";

export interface User {
  id: number;
  username: string;
  role: UserRole;
  is_active: boolean;
  created_at: string;
}

export interface AuthResponse {
  access_token: string;
  token_type: string;
  user: User;
}

export interface RegistrationStatus {
  allow_registration: boolean;
  invite_code_required: boolean;
  has_admin: boolean;
}

export interface AdminSettings {
  allow_registration: boolean;
  invite_code: string;
  max_upload_mb: number;
}

export interface Book {
  id: number;
  user_id?: number;
  title: string;
  author: string;
  total_volumes: number;
  total_chapters: number;
  total_chars: number;
  read_progress_ch: number;
  has_cover?: boolean;
  cover_url?: string | null;
  source_type?: "local" | "external";
  source_platform?: "fanqie" | "qidian" | "other" | "";
  source_url?: string;
  synopsis?: string;
  has_full_text?: boolean;
  created_at: string;
  updated_at: string;
}

export interface ExternalBookPreview {
  source_platform: "fanqie" | "qidian" | "other";
  source_url: string;
  book_id: string;
  title: string;
  author: string;
  synopsis: string;
  cover_url_remote: string;
  total_chapters: number;
  read_progress_ch: number;
  snippet: string;
  fetched_remote: boolean;
  note: string;
}

export interface ExternalBookCreatePayload {
  title: string;
  author?: string;
  source_platform?: "fanqie" | "qidian" | "other" | "";
  source_url?: string;
  synopsis?: string;
  total_chapters?: number;
  read_progress_ch?: number;
  cover_url_remote?: string | null;
}

export interface ChatImageAttachment {
  id: string;
  data_base64: string;
  mime_type: "image/png" | "image/jpeg" | "image/webp";
  previewUrl: string;
  name?: string;
}

export interface IncomingSharePayload {
  type: "text" | "image";
  text?: string;
  imageBase64?: string;
  mimeType?: string;
}

export interface ScannedLocalBook {
  id: string;
  uri?: string;
  file?: File;
  name: string;
  title: string;
  ext: string;
  sizeBytes: number;
  lastModified: number;
  relativePath?: string;
}

export type AndroidScanEvent =
  | { type: "scan_started" }
  | {
      type: "scan_result";
      folderName: string;
      items: Array<{
        uri: string;
        name: string;
        title: string;
        ext: string;
        sizeBytes: number;
        lastModified: number;
        relativePath: string;
      }>;
    }
  | { type: "scan_cancelled" }
  | { type: "scan_error"; message: string }
  | { type: "import_progress"; current: number; total: number; name: string }
  | { type: "import_done"; imported: number; failed: number; errors: string[] };

export interface BookDetail extends Book {
  alias_count: number;
  wiki_count: number;
}

export interface VolumeSummaryProgress {
  completed_chunks?: number;
  total_chunks?: number;
  error?: string;
}

export interface Volume {
  id: number;
  volume_num: number;
  title: string;
  start_chapter: number;
  end_chapter: number;
  summary_status: "none" | "generating" | "paused" | "ready" | "error";
  summary_locked: boolean;
  summary_md: string;
  summary_progress: VolumeSummaryProgress | null;
}

export interface VolumeSplitItem {
  title: string;
  start_chapter: number;
  end_chapter: number;
}

export interface VolumeStatusResponse {
  running: boolean;
  volumes: Array<{
    id: number;
    volume_num: number;
    title: string;
    summary_status: Volume["summary_status"];
    summary_progress: VolumeSummaryProgress | null;
  }>;
}

export interface ChapterListItem {
  id: number;
  volume_id: number;
  chapter_num: number;
  title: string;
  char_count: number;
}

export interface ChapterListResponse {
  total: number;
  page: number;
  page_size: number;
  items: ChapterListItem[];
}

export interface HighlightPosition {
  start: number;
  end: number;
}

export interface ChapterDetail {
  id: number;
  book_id: number;
  volume_id: number;
  chapter_num: number;
  title: string;
  content: string;
  char_count: number;
  volume_num: number;
  volume_title: string;
  highlight_positions: HighlightPosition[];
}

export interface AliasItem {
  id: number;
  canonical_name: string;
  aliases: string[];
}

export interface WikiNote {
  id: number;
  entity_name: string;
  category: string;
  content_md: string;
  source_chapters: number[];
  updated_at: string;
}

export interface NovelCardAttribute {
  label: string;
  value: string;
}

export interface NovelCardTimelineItem {
  stage: string;
  chapter_range: string;
  anchor_chapter: number;
  event: string;
}

export interface NovelCardRelation {
  target: string;
  relation: string;
  anchor_chapter: number;
}

export interface NovelCardActivityBucket {
  start_ch: number;
  end_ch: number;
  matching_chapters: number;
  occurrences: number;
}

export interface NovelCardActivity {
  first_chapter: number | null;
  last_chapter: number | null;
  matching_chapters: number;
  total_occurrences: number;
  buckets: NovelCardActivityBucket[];
}

export interface NovelCard {
  id: number;
  book_id: number;
  card_type: NovelCardType;
  real_name: string;
  role_badge: string;
  aliases: string[];
  titles: string[];
  status_summary: string;
  summary: string;
  attributes: NovelCardAttribute[];
  timeline: NovelCardTimelineItem[];
  relations: NovelCardRelation[];
  source_chapters: number[];
  as_of_chapter: number;
  spoiler_hidden_count: number;
  activity?: NovelCardActivity;
  created_at: string;
  updated_at: string;
}

export interface DiscoveredEntity {
  name: string;
  card_type: NovelCardType;
  role_badge: string;
  reason: string;
  existing_card_id: number | null;
}

export interface DocumentItem {
  id: number;
  user_id?: number;
  filename: string;
  file_type: "pdf" | "pptx" | "docx" | "md" | "txt";
  total_pages: number;
  total_chars: number;
  has_scanned_pages: boolean;
  scanned_page_count: number;
  retrieval_mode: "direct" | "paginated_fts";
  created_at: string;
}

export interface DocPageOutline {
  page_num: number;
  heading: string;
  char_count: number;
  text_density: number;
  is_scanned_suspect: boolean;
}

export interface DocumentDetail extends DocumentItem {
  has_ocr_assets?: boolean;
  pages_outline: DocPageOutline[];
}

export interface DocOcrStatus {
  running: boolean;
  total_pages: number;
  completed_pages: number;
  failed_pages: number;
  current_page: number | null;
  last_error: string;
  has_ocr_assets: boolean;
}

export interface DocPageDetail {
  id: number;
  doc_id: number;
  page_num: number;
  heading: string;
  content: string;
  char_count: number;
  text_density: number;
  is_scanned_suspect: boolean;
}

export interface ProviderPreset {
  id: string;
  name: string;
  protocol: ProtocolType;
  base_url: string;
  default_model: string;
  description: string;
}

export interface ProviderItem {
  id: number;
  name: string;
  protocol: ProtocolType;
  base_url: string;
  api_key_masked: string;
  model_name: string;
  is_default: boolean;
  supports_tools: boolean;
  use_react_fallback: boolean;
  created_at: string;
  updated_at: string;
}

export interface ProviderCreatePayload {
  name: string;
  protocol: ProtocolType;
  base_url: string;
  api_key: string;
  model_name: string;
  is_default?: boolean;
  supports_tools?: boolean;
  use_react_fallback?: boolean;
}

export interface ProviderTestResult {
  connectivity_ok: boolean;
  latency_ms: number;
  supports_tools: boolean;
  recommended_react_fallback: boolean;
  detail: string;
}

export interface SessionQuestionPreview {
  message_id: number;
  index: number;
  question: string;
  answer_preview: string;
  citations_count: number;
  created_at: string;
}

export interface ChatSession {
  id: number;
  user_id: number;
  mode: AppMode;
  target_id: number;
  title: string;
  summary?: string;
  summary_source?: "none" | "local" | "ai";
  question_count?: number;
  message_count?: number;
  total_citations?: number;
  last_question?: string;
  questions?: SessionQuestionPreview[];
  created_at: string;
  updated_at: string;
}

export interface ToolTraceItem {
  round?: number;
  tool?: string;
  arguments?: Record<string, unknown>;
  result_chars?: number;
  total_tool_chars?: number;
  mode?: string;
  total_chars?: number;
  status?: "running" | "done";
}

export interface ChapterCitation {
  type: "chapter";
  chapter_num: number;
  title: string;
  volume_num: number;
  volume_title: string;
  focus_keyword?: string;
}

export interface PageCitation {
  type: "page";
  page_num: number;
  heading: string;
  is_scanned_suspect: boolean;
}

export type Citation = ChapterCitation | PageCitation;

export interface ChatMessage {
  id: number;
  session_id: number;
  role: "user" | "assistant" | "system";
  content: string;
  tool_trace: ToolTraceItem[];
  citations: Citation[];
  created_at: string;
}

export interface ChatStreamRequest {
  mode: AppMode;
  target_id: number;
  message: string;
  session_id?: number | null;
  provider_id?: number | null;
  max_chapter?: number | null;
  scenario?: NovelScenario;
  images?: Array<{ data_base64: string; mime_type: string }>;
}

export interface SSEHandlers {
  onSession?: (sessionId: number) => void;
  onToolStart?: (data: ToolTraceItem) => void;
  onToolDone?: (data: ToolTraceItem) => void;
  onDelta?: (text: string) => void;
  onResetDraft?: () => void;
  onCards?: (cards: NovelCard[]) => void;
  onCitations?: (citations: Citation[]) => void;
  onDone?: (data: { session_id: number; message_id: number }) => void;
  onError?: (detail: string) => void;
}

declare global {
  interface Window {
    ScrollLensApp?: {
      openServerConfig: () => void;
      getServerUrl?: () => string;
      getAppVersion?: () => string;
      setSystemTheme?: (isDark: boolean) => void;
      consumePendingShare?: () => string;
      readClipboardText?: () => string;
      consumePendingClipboardHint?: () => string;
      hasSavedScanFolder?: () => boolean;
      scanLocalBooks?: (forcePickFolder: boolean) => void;
      importScannedBooks?: (urisJson: string, authToken: string) => void;
    };
    __scrollLensHandleBack?: () => boolean;
    __scrollLensReceiveShare?: (payload: IncomingSharePayload) => void;
    __scrollLensReceiveClipboardHint?: (payload: { text: string }) => void;
    __scrollLensLocalScanEvent?: (event: AndroidScanEvent) => void;
  }
}
