export type PlatformId = 'douyin' | 'bilibili' | 'xiaohongshu' | 'youtube' | 'kuaishou';

export interface PlatformCategory {
  id: string;
  name: string;
  url: string;
  description?: string;
  icon?: string;
}

export interface PlatformConfig {
  id: PlatformId;
  name: string;
  englishName: string;
  badge: string;
  brandColor: string;
  accentColor: string;
  homeUrl: string;
  searchUrlTemplate: string;
  loginUrl: string;
  partition: string;
  categories: PlatformCategory[];
}

export type ViewMode = 'platform' | 'favorites' | 'history' | 'settings';

export type LayoutMode = 'single' | 'split' | 'triple' | 'quad';
export type PaneId = string;

export interface PaneInfo {
  id: string; // 'pane-1', 'pane-2', etc. (or 'left', 'right')
  platform: PlatformId;
}

export interface SplitConfig {
  mode: LayoutMode;
  leftPlatform: PlatformId;
  rightPlatform: PlatformId;
  focusedPane: PaneId;
  splitRatio: number; // between 0.25 and 0.75, default 0.5
  panes?: PaneInfo[];
  focusedPaneId?: string;
  horizontalRatio?: number; // between 0.25 and 0.75, default 0.5
}

export interface SplitBounds {
  left: ContentBounds;
  right: ContentBounds;
  paneBounds?: Record<string, ContentBounds>;
}

export interface BookmarkItem {
  id: string;
  platform: PlatformId;
  title: string;
  url: string;
  coverUrl?: string;
  author?: string;
  authorAvatar?: string;
  duration?: string;
  playCount?: string;
  likeCount?: string;
  createdAt: number;
  notes?: string;
  category?: string;
}

export interface HistoryItem {
  id: string;
  platform: PlatformId;
  title: string;
  url: string;
  visitedAt: number;
}

export type ThemeId =
  | 'dark'
  | 'light'
  | 'cat'
  | 'cyberpunk'
  | 'forest'
  | 'sunset'
  | 'nordic'
  | 'sakura'
  | 'adventure'
  | 'system';

export interface WindowBounds {
  width: number;
  height: number;
  x?: number;
  y?: number;
  isMaximized?: boolean;
}

export interface MemoryUsageInfo {
  totalMB: number;
  processCount: number;
  details: Array<{ type: string; label: string; mb: number }>;
}

export interface AppSettings {
  theme: ThemeId;
  lastPlatform: PlatformId;
  sidebarCollapsed: boolean;
  hardwareAcceleration: boolean;
  clearCacheOnExit: boolean;
  /** Aggressively hibernate idle background platform renderers to save RAM (default true) */
  memorySaver?: boolean;
  userAgentType: 'default' | 'chrome' | 'edge';
  customUserAgent?: string;
  muteOnBackground?: boolean;
  rememberWindowSize?: boolean;
  windowBounds?: WindowBounds;
  enabledPlatformIds?: PlatformId[];
  platformSetupCompleted?: boolean;
  splitConfig?: SplitConfig;
  customBgEnabled?: boolean;
  customBgImage?: string;
  customBgBlur?: number;
  customBgOpacity?: number;
  downloadDir?: string;
  closeAction?: 'ask' | 'exit' | 'tray';
}

export interface NavigationState {
  canGoBack: boolean;
  canGoForward: boolean;
  isLoading: boolean;
  currentUrl: string;
  title: string;
  hasError?: boolean;
  errorCode?: number;
  errorDescription?: string;
}

export interface PlatformSessionStatus {
  platform: PlatformId;
  isLoggedIn: boolean;
  cookieCount: number;
  lastChecked: number;
  accountName?: string;
  avatarUrl?: string;
}

export interface TriVideoStorageData {
  bookmarks: BookmarkItem[];
  history: HistoryItem[];
  settings: AppSettings;
  downloadHistory?: DownloadHistoryRecord[];
}

export interface BatchSearchResult {
  query: string;
  totalPlatforms: number;
  submittedPlatforms: PlatformId[];
  failedPlatforms: { platform: PlatformId; reason: string }[];
}

export interface ContentBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface AppBootstrapState {
  platforms: PlatformConfig[];
  settings: AppSettings;
  isMaximized: boolean;
  splitConfig: SplitConfig;
}

export interface ElectronAPI {
  getBootstrapState?: () => Promise<AppBootstrapState>;
  // Platform & View Management
  switchPlatform: (platform: PlatformId) => Promise<boolean>;
  openUrlInPlatform?: (platform: PlatformId, url: string, paneId?: string) => Promise<void>;
  getPlatforms: () => Promise<PlatformConfig[]>;
  getActivePlatform: () => Promise<PlatformId>;
  setContentBounds: (bounds: ContentBounds) => Promise<void>;
  setViewMode: (mode: ViewMode) => Promise<void>;
  setPlatformViewVisible: (visible: boolean) => Promise<void>;
  setDrawerReserveWidth: (widthPx: number) => Promise<void>;
  searchAll: (query: string) => Promise<BatchSearchResult>;
  searchActive?: (query: string) => Promise<BatchSearchResult>;
  releaseBackgroundViews?: () => Promise<{ releasedCount: number }>;
  getMemoryUsage?: () => Promise<MemoryUsageInfo | null>;

  // Split-Screen Layout Management
  setLayoutMode: (mode: LayoutMode) => Promise<boolean>;
  getLayoutMode: () => Promise<LayoutMode>;
  getSplitConfig: () => Promise<SplitConfig>;
  setSplitPlatform: (pane: PaneId, platform: PlatformId) => Promise<boolean>;
  setPanePlatform: (paneId: string, platform: PlatformId) => Promise<boolean>;
  setFocusedPane: (pane: PaneId) => Promise<void>;
  setSplitBounds: (bounds: SplitBounds) => Promise<void>;
  setMultiPaneBounds: (bounds: Record<string, ContentBounds>) => Promise<void>;
  onSplitConfigChange: (callback: (config: SplitConfig) => void) => () => void;

  // Navigation
  navigate: (url: string) => Promise<void>;
  goBack: () => Promise<void>;
  goForward: () => Promise<void>;
  reload: () => Promise<void>;
  stopLoading: () => Promise<void>;
  openExternal: (url: string) => Promise<void>;
  getNavigationState: () => Promise<NavigationState>;
  getPageMetadata?: (paneId?: string) => Promise<{
    title: string;
    url: string;
    coverUrl?: string;
    author?: string;
    duration?: string;
  }>;
  onNavigationStateChange: (callback: (state: NavigationState) => void) => () => void;

  // Session & Auth
  getSessionStatus: (platform?: PlatformId) => Promise<Record<PlatformId, PlatformSessionStatus>>;
  clearPlatformSession: (platform: PlatformId) => Promise<void>;
  clearAllCache: () => Promise<void>;
  openLoginModal: (platform: PlatformId) => Promise<void>;
  onSessionStatusChange: (callback: (statuses: Record<PlatformId, PlatformSessionStatus>) => void) => () => void;

  // Bookmarks & History
  getBookmarks: () => Promise<BookmarkItem[]>;
  addBookmark: (item: Omit<BookmarkItem, 'id' | 'createdAt'>) => Promise<BookmarkItem>;
  removeBookmark: (id: string) => Promise<boolean>;
  getHistory: () => Promise<HistoryItem[]>;
  clearHistory: () => Promise<void>;
  removeHistoryItem: (id: string) => Promise<boolean>;

  // Settings & Theme
  getSettings: () => Promise<AppSettings>;
  respondCloseDialog?: (action: 'exit' | 'tray' | 'cancel', remember: boolean) => void;
  updateSettings: (settings: Partial<AppSettings>) => Promise<AppSettings>;
  onThemeChange: (callback: (theme: ThemeId) => void) => () => void;

  // Software Overwrite Updates
  checkForUpdates: () => Promise<UpdateInfo>;
  downloadAndInstallUpdate: (url?: string) => Promise<{ success: boolean; message: string }>;
  openReleasePage: (url?: string) => Promise<void>;
  getAppVersion: () => Promise<string>;
  onUpdateProgress: (callback: (progress: { percent: number; transferred: number; total: number }) => void) => () => void;

  // Window Controls
  minimizeWindow: () => Promise<void>;
  maximizeWindow: () => Promise<void>;
  closeWindow: () => Promise<void>;
  isMaximized: () => Promise<boolean>;
  onMaximizeChange: (callback: (isMax: boolean) => void) => () => void;
  exitFullscreen: () => Promise<void>;
  isFullscreen: () => Promise<boolean>;
  onFullscreenChange: (callback: (isFs: boolean) => void) => () => void;

  // Single-Item Manual Media Sniffing & Watermark-Free Download (Private-Dev Local Only)
  sniffCurrentMedia: (paneId?: string) => Promise<SniffedMediaInfo>;
  startMediaDownload: (request: MediaDownloadRequest) => Promise<MediaDownloadTask>;
  getBinaryStatus: () => Promise<BinaryToolStatus>;
  installBinaries: () => Promise<{ success: boolean; message: string; status: BinaryToolStatus }>;
  cancelMediaDownload: (taskId: string) => Promise<boolean>;
  chooseDownloadDirectory: () => Promise<string | null>;
  setDownloadDirectory: (dir: string | null) => Promise<string>;
  openDownloadFolder: (targetPath?: string) => Promise<void>;
  getDownloadHistory: () => Promise<DownloadHistoryRecord[]>;
  clearDownloadHistory: () => Promise<void>;
  removeDownloadHistoryItem: (id: string) => Promise<boolean>;
  retryDownload: (historyId: string) => Promise<MediaDownloadTask>;
  openDownloadedFile: (filePath: string) => Promise<boolean>;
  onMediaDownloadProgress: (callback: (task: MediaDownloadTask) => void) => () => void;
}

export type MediaDownloadType = 'video' | 'audio' | 'images';

export type MediaEngineType = 'engine-a' | 'engine-b';

export interface SniffedMediaInfo {
  platform: PlatformId;
  paneId: string;
  paneLabel: string;
  pageUrl: string;
  title: string;
  author?: string;
  coverUrl?: string;
  duration?: string;
  hasVideo: boolean;
  hasAudio: boolean;
  hasImages: boolean;
  isImagePost: boolean;
  videoUrl?: string;
  audioUrl?: string;
  imageUrls: string[];
  qualityLabel?: string;
  engineRecommended: MediaEngineType;
  sniffTimestamp: number;
}

export interface BinaryToolStatus {
  ytdlpAvailable: boolean;
  ytdlpPath: string | null;
  ffmpegAvailable: boolean;
  ffmpegPath: string | null;
  binDir: string;
  downloadDir: string;
}

export interface MediaDownloadTask {
  taskId: string;
  platform: PlatformId;
  title: string;
  type: MediaDownloadType;
  engine: MediaEngineType;
  status: 'pending' | 'downloading' | 'merging' | 'completed' | 'error' | 'cancelled';
  percent: number;
  transferredBytes: number;
  totalBytes: number;
  statusText: string;
  outputPath?: string;
  outputDir: string;
  savedFiles?: string[];
  error?: string;
  createdAt: number;
}

export interface MediaDownloadRequest {
  platform?: PlatformId;
  paneId?: string;
  type: MediaDownloadType;
  preferredEngine?: MediaEngineType;
  sniffedInfo?: SniffedMediaInfo;
}

export interface DownloadHistoryRecord {
  id: string;
  title: string;
  platform: PlatformId;
  type: MediaDownloadType;
  engine: MediaEngineType;
  status: 'completed' | 'error' | 'cancelled';
  percent: number;
  statusText: string;
  error?: string;
  outputPath?: string;
  outputDir: string;
  savedFiles?: string[];
  sizeBytes?: number;
  createdAt: number;
  finishedAt: number;
  pageUrl?: string;
  videoUrl?: string;
  audioUrl?: string;
  imageUrls?: string[];
  isImagePost?: boolean;
  author?: string;
}

export interface UpdateInfo {
  hasUpdate: boolean;
  currentVersion: string;
  latestVersion: string;
  releaseName: string;
  releaseNotes: string;
  releaseUrl: string;
  downloadUrl: string | null;
  publishedAt: string;
}

declare global {
  interface Window {
    triVideoAPI: ElectronAPI;
  }
}

