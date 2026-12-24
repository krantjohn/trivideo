import { app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import {
  TriVideoStorageData,
  BookmarkItem,
  HistoryItem,
  AppSettings,
  PlatformId,
  WindowBounds,
  DownloadHistoryRecord,
} from '../types';

export const ALL_PLATFORM_IDS: PlatformId[] = ['bilibili', 'douyin', 'xiaohongshu', 'youtube', 'kuaishou'];

const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  lastPlatform: 'bilibili',
  sidebarCollapsed: false,
  hardwareAcceleration: true,
  clearCacheOnExit: false,
  memorySaver: true,
  userAgentType: 'chrome',
  muteOnBackground: false,
  rememberWindowSize: true,
  enabledPlatformIds: [...ALL_PLATFORM_IDS],
  platformSetupCompleted: false,
  customBgEnabled: false,
  customBgImage: '',
  customBgBlur: 16,
  customBgOpacity: 0.65,
  closeAction: 'ask',
};

export class StorageManager {
  private filePath: string;
  private data: TriVideoStorageData;
  private downloadHistory: DownloadHistoryRecord[] = [];
  private saveGeneration: number = 0;
  private pendingSaveTimer: NodeJS.Timeout | null = null;
  private isDirty: boolean = false;

  constructor(customPath?: string) {
    if (customPath) {
      this.filePath = customPath;
    } else {
      const userDataDir = app ? app.getPath('userData') : process.cwd();
      this.filePath = path.join(userDataDir, 'trivideo-data.json');
    }
    this.data = this.loadData();
    this.loadDownloadHistory();
  }

  public sanitizeEnabledPlatforms(platforms?: any): PlatformId[] {
    if (!Array.isArray(platforms)) {
      return [...ALL_PLATFORM_IDS];
    }
    const valid = platforms.filter((p): p is PlatformId => ALL_PLATFORM_IDS.includes(p));
    return valid.length > 0 ? valid : [...ALL_PLATFORM_IDS];
  }

  public sanitizeWindowBounds(raw?: any): WindowBounds | undefined {
    if (!raw || typeof raw !== 'object') return undefined;
    const width = Number(raw.width);
    const height = Number(raw.height);
    if (!Number.isFinite(width) || !Number.isFinite(height) || width < 400 || height < 300) {
      return undefined;
    }
    const sanitized: WindowBounds = {
      width: Math.max(1024, Math.round(width)),
      height: Math.max(650, Math.round(height)),
      isMaximized: Boolean(raw.isMaximized),
    };
    const x = raw.x !== undefined ? Number(raw.x) : NaN;
    const y = raw.y !== undefined ? Number(raw.y) : NaN;
    if (Number.isFinite(x) && Number.isFinite(y)) {
      sanitized.x = Math.round(x);
      sanitized.y = Math.round(y);
    }
    return sanitized;
  }

  private loadData(): TriVideoStorageData {
    try {
      if (fs.existsSync(this.filePath)) {
        const raw = fs.readFileSync(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw);
        const parsedSettings = parsed.settings || {};

        // Existing user migration check:
        // If file exists and platformSetupCompleted is undefined, existing user -> mark completed = true
        const platformSetupCompleted =
          typeof parsedSettings.platformSetupCompleted === 'boolean'
            ? parsedSettings.platformSetupCompleted
            : true;

        const enabledPlatformIds = this.sanitizeEnabledPlatforms(parsedSettings.enabledPlatformIds);

        let lastPlatform: PlatformId = parsedSettings.lastPlatform || DEFAULT_SETTINGS.lastPlatform;
        if (!enabledPlatformIds.includes(lastPlatform)) {
          lastPlatform = enabledPlatformIds[0];
        }

        return {
          bookmarks: Array.isArray(parsed.bookmarks) ? parsed.bookmarks : [],
          history: Array.isArray(parsed.history) ? parsed.history : [],
          settings: {
            ...DEFAULT_SETTINGS,
            ...parsedSettings,
            rememberWindowSize:
              typeof parsedSettings.rememberWindowSize === 'boolean'
                ? parsedSettings.rememberWindowSize
                : DEFAULT_SETTINGS.rememberWindowSize,
            windowBounds: this.sanitizeWindowBounds(parsedSettings.windowBounds),
            platformSetupCompleted,
            enabledPlatformIds,
            lastPlatform,
          },
        };
      }
    } catch (err) {
      console.error('[StorageManager] Failed to load data, using defaults:', err);
    }
    return {
      bookmarks: this.getDefaultBookmarks(),
      history: [],
      settings: {
        ...DEFAULT_SETTINGS,
        enabledPlatformIds: [...ALL_PLATFORM_IDS],
        platformSetupCompleted: false,
      },
    };
  }

  private getDefaultBookmarks(): BookmarkItem[] {
    return [
      {
        id: 'bm-bili-portal-1',
        platform: 'bilibili',
        title: '哔哩哔哩 · 热门全站综合榜',
        url: 'https://www.bilibili.com/v/popular/all',
        author: '哔哩哔哩官方',
        duration: '榜单实时更新',
        createdAt: Date.now() - 86400000 * 2,
        notes: 'B站全网最新最高人气优质视频综合排行',
        category: '热门精选',
      },
      {
        id: 'bm-douyin-portal-1',
        platform: 'douyin',
        title: '抖音 · 今日热点排行榜',
        url: 'https://www.douyin.com/hot',
        author: '抖音热点',
        duration: '实时更新',
        createdAt: Date.now() - 86400000 * 1,
        notes: '抖音当下最热门视频话题与即时热搜',
        category: '热点榜单',
      },
      {
        id: 'bm-xhs-portal-1',
        platform: 'xiaohongshu',
        title: '小红书 · 探索发现精彩笔记',
        url: 'https://www.xiaohongshu.com/explore',
        author: '小红书精选',
        duration: '图文与视频',
        createdAt: Date.now() - 86400000 * 0.5,
        notes: '优质生活方式分享与前沿灵感发现',
        category: '探索发现',
      },
      {
        id: 'bm-yt-portal-1',
        platform: 'youtube',
        title: 'YouTube · 热门内容',
        url: 'https://www.youtube.com/feed/trending',
        author: 'YouTube',
        duration: '实时更新',
        createdAt: Date.now() - 86400000 * 0.2,
        notes: '全球热门流行视频与趋势内容',
        category: '热门精选',
      },
      {
        id: 'bm-ks-portal-1',
        platform: 'kuaishou',
        title: '快手 · 精选热榜推荐',
        url: 'https://www.kuaishou.com/',
        author: '快手精选',
        duration: '短视频·直播',
        createdAt: Date.now() - 86400000 * 0.1,
        notes: '快手实时热门精选与高人气短视频',
        category: '精选发现',
      },
    ];
  }

  private saveData(): void {
    this.saveGeneration++;
    if (this.pendingSaveTimer) {
      clearTimeout(this.pendingSaveTimer);
      this.pendingSaveTimer = null;
    }
    this.isDirty = false;
    try {
      const dir = path.dirname(this.filePath);
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
      }
      const tmpPath = `${this.filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify(this.data), 'utf-8');
      fs.renameSync(tmpPath, this.filePath);
    } catch (err) {
      console.error('[StorageManager] Failed to save data:', err);
    }
  }

  private scheduleSaveData(delayMs: number = 400): void {
    const gen = ++this.saveGeneration;
    this.isDirty = true;
    if (this.pendingSaveTimer) {
      clearTimeout(this.pendingSaveTimer);
    }
    this.pendingSaveTimer = setTimeout(() => {
      this.pendingSaveTimer = null;
      if (gen !== this.saveGeneration) return;
      try {
        const dir = path.dirname(this.filePath);
        if (!fs.existsSync(dir)) {
          fs.mkdirSync(dir, { recursive: true });
        }
        const serialized = JSON.stringify(this.data);
        const asyncTmpPath = `${this.filePath}.async.${gen}.tmp`;
        fs.promises
          .writeFile(asyncTmpPath, serialized, 'utf-8')
          .then(() => {
            if (gen !== this.saveGeneration) {
              fs.unlink(asyncTmpPath, () => {});
              return;
            }
            fs.renameSync(asyncTmpPath, this.filePath);
            this.isDirty = false;
          })
          .catch((err) => {
            fs.unlink(asyncTmpPath, () => {});
            console.error('[StorageManager] Failed async save data:', err);
          });
      } catch (err) {
        console.error('[StorageManager] Failed to schedule save data:', err);
      }
    }, delayMs);
    if (typeof this.pendingSaveTimer.unref === 'function') {
      this.pendingSaveTimer.unref();
    }
  }

  public flushSync(): void {
    if (this.pendingSaveTimer) {
      clearTimeout(this.pendingSaveTimer);
      this.pendingSaveTimer = null;
    }
    if (this.isDirty) {
      this.saveData();
    }
  }

  // Bookmarks
  public getBookmarks(): BookmarkItem[] {
    return [...this.data.bookmarks];
  }

  public addBookmark(item: Omit<BookmarkItem, 'id' | 'createdAt'>): BookmarkItem {
    const newItem: BookmarkItem = {
      ...item,
      id: `bm-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      createdAt: Date.now(),
    };
    this.data.bookmarks = this.data.bookmarks.filter((b) => b.url !== newItem.url);
    this.data.bookmarks.unshift(newItem);
    this.saveData();
    return newItem;
  }

  public removeBookmark(id: string): boolean {
    const idx = this.data.bookmarks.findIndex((b) => b.id === id);
    if (idx !== -1) {
      this.data.bookmarks.splice(idx, 1);
      this.saveData();
      return true;
    }
    return false;
  }

  // History
  public getHistory(): HistoryItem[] {
    return [...this.data.history];
  }

  public addHistory(platform: PlatformId, title: string, url: string): void {
    // Avoid spamming consecutive identical entries
    if (this.data.history.length > 0) {
      const latest = this.data.history[0];
      if (latest.url === url && Date.now() - latest.visitedAt < 10000) {
        return;
      }
    }
    const item: HistoryItem = {
      id: `hist-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      platform,
      title: title || url,
      url,
      visitedAt: Date.now(),
    };
    this.data.history.unshift(item);
    // Limit history length to 200 items
    if (this.data.history.length > 200) {
      this.data.history = this.data.history.slice(0, 200);
    }
    this.scheduleSaveData();
  }

  public removeHistoryItem(id: string): boolean {
    const idx = this.data.history.findIndex((h) => h.id === id);
    if (idx !== -1) {
      this.data.history.splice(idx, 1);
      this.saveData();
      return true;
    }
    return false;
  }

  public clearHistory(): void {
    this.data.history = [];
    this.saveData();
  }

  // Settings
  // Download History (persisted separately from browsing history, max 100 entries)
  private getDownloadHistoryFile(): string {
    return this.filePath + '.downloads.json';
  }

  private loadDownloadHistory(): void {
    try {
      const p = this.getDownloadHistoryFile();
      if (fs.existsSync(p)) {
        const raw = JSON.parse(fs.readFileSync(p, 'utf-8'));
        if (Array.isArray(raw)) this.downloadHistory = raw.slice(0, 100);
      }
    } catch {
      this.downloadHistory = [];
    }
  }

  private saveDownloadHistoryNow(): void {
    try {
      const tmp = this.getDownloadHistoryFile() + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.downloadHistory), 'utf-8');
      fs.renameSync(tmp, this.getDownloadHistoryFile());
    } catch (err) {
      console.error('[StorageManager] Failed to save download history:', err);
    }
  }

  public getDownloadHistory(): DownloadHistoryRecord[] {
    return this.downloadHistory.map((r) => ({ ...r, savedFiles: r.savedFiles ? [...r.savedFiles] : undefined }));
  }

  public upsertDownloadHistory(record: DownloadHistoryRecord): void {
    const idx = this.downloadHistory.findIndex((r) => r.id === record.id);
    if (idx >= 0) this.downloadHistory.splice(idx, 1);
    this.downloadHistory.unshift(record);
    if (this.downloadHistory.length > 100) this.downloadHistory.length = 100;
    this.saveDownloadHistoryNow();
  }

  public getDownloadHistoryRecord(id: string): DownloadHistoryRecord | undefined {
    const rec = this.downloadHistory.find((r) => r.id === id);
    return rec ? { ...rec } : undefined;
  }

  public removeDownloadHistoryItem(id: string): boolean {
    const before = this.downloadHistory.length;
    this.downloadHistory = this.downloadHistory.filter((r) => r.id !== id);
    if (this.downloadHistory.length !== before) {
      this.saveDownloadHistoryNow();
      return true;
    }
    return false;
  }

  public clearDownloadHistory(): void {
    this.downloadHistory = [];
    this.saveDownloadHistoryNow();
  }

  public getSettings(): AppSettings {
    return { ...this.data.settings };
  }

  public getBootstrapSettings(): AppSettings {
    const s = { ...this.data.settings };
    if (!s.customBgEnabled && s.customBgImage && s.customBgImage.length > 512) {
      s.customBgImage = '';
    }
    return s;
  }

  private applySettingsPartial(partial: Partial<AppSettings>): AppSettings {
    const nextSettings = { ...this.data.settings, ...partial };
    if (partial.enabledPlatformIds !== undefined) {
      nextSettings.enabledPlatformIds = this.sanitizeEnabledPlatforms(partial.enabledPlatformIds);
    }
    if (nextSettings.enabledPlatformIds && !nextSettings.enabledPlatformIds.includes(nextSettings.lastPlatform)) {
      nextSettings.lastPlatform = nextSettings.enabledPlatformIds[0];
    }
    if (partial.customBgBlur !== undefined) {
      nextSettings.customBgBlur = Math.max(0, Math.min(50, Number(partial.customBgBlur) || 0));
    }
    if (partial.customBgOpacity !== undefined) {
      nextSettings.customBgOpacity = Math.max(0, Math.min(1, Number(partial.customBgOpacity) || 0));
    }
    if (partial.closeAction !== undefined) {
      nextSettings.closeAction = ['ask', 'exit', 'tray'].includes(partial.closeAction) ? partial.closeAction : 'ask';
    }
    if (partial.downloadDir !== undefined) {
      nextSettings.downloadDir = typeof partial.downloadDir === 'string' ? partial.downloadDir.trim() : '';
    }
    if (partial.windowBounds !== undefined) {
      nextSettings.windowBounds = this.sanitizeWindowBounds(partial.windowBounds);
    }
    if (partial.rememberWindowSize !== undefined) {
      nextSettings.rememberWindowSize = Boolean(partial.rememberWindowSize);
    }
    this.data.settings = nextSettings;
    return nextSettings;
  }

  public updateSettings(partial: Partial<AppSettings>): AppSettings {
    this.applySettingsPartial(partial);
    this.saveData();
    return { ...this.data.settings };
  }

  /**
   * Debounced settings persistence for high-frequency navigation/focus/split updates
   * so writing large JSON (e.g. customBgImage) never blocks the Electron main thread.
   */
  public updateSettingsDeferred(partial: Partial<AppSettings>): AppSettings {
    this.applySettingsPartial(partial);
    this.scheduleSaveData(300);
    return { ...this.data.settings };
  }
}
