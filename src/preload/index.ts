import { contextBridge, ipcRenderer } from 'electron';
import {
  ElectronAPI,
  AppBootstrapState,
  PlatformId,
  ViewMode,
  ContentBounds,
  AppSettings,
  BookmarkItem,
  NavigationState,
  PlatformSessionStatus,
  LayoutMode,
  PaneId,
  SplitConfig,
  SplitBounds,
  ThemeId,
  MediaDownloadRequest,
  MediaDownloadTask,
} from '../types';

// Kick off single-roundtrip bootstrap IPC immediately while renderer bundle parses
let initialBootstrapPromise: Promise<AppBootstrapState | null> | null = ipcRenderer
  .invoke('app:getBootstrap')
  .catch(() => null);

const api: ElectronAPI = {
  getBootstrapState: () => {
    if (initialBootstrapPromise) {
      const p = initialBootstrapPromise;
      initialBootstrapPromise = null;
      return p.then((res) => res || ipcRenderer.invoke('app:getBootstrap'));
    }
    return ipcRenderer.invoke('app:getBootstrap');
  },
  // Platform & View Management
  switchPlatform: (platform: PlatformId) => ipcRenderer.invoke('platform:switch', platform),
  openUrlInPlatform: (platform: PlatformId, url: string, paneId?: string) => ipcRenderer.invoke('platform:openInPlatform', platform, url, paneId),
  getPlatforms: () => ipcRenderer.invoke('platform:getConfigs'),
  getActivePlatform: () => ipcRenderer.invoke('platform:getActive'),
  setContentBounds: (bounds: ContentBounds) => ipcRenderer.invoke('platform:setBounds', bounds),
  setViewMode: (mode: ViewMode) => ipcRenderer.invoke('platform:setViewMode', mode),
  setPlatformViewVisible: (visible: boolean) => ipcRenderer.invoke('platform:setVisible', visible),
  setDrawerReserveWidth: (widthPx: number) => ipcRenderer.invoke('platform:setDrawerReserve', widthPx),
  searchAll: (query: string) => ipcRenderer.invoke('platform:searchAll', query),
  searchActive: (query: string) => ipcRenderer.invoke('platform:searchActive', query),
  releaseBackgroundViews: () => ipcRenderer.invoke('platform:releaseBackground'),
  getMemoryUsage: () => ipcRenderer.invoke('app:getMemoryUsage'),



  // Split-Screen Layout Management

  setLayoutMode: (mode: LayoutMode) => ipcRenderer.invoke('layout:setMode', mode),

  getLayoutMode: () => ipcRenderer.invoke('layout:getMode'),

  getSplitConfig: () => ipcRenderer.invoke('split:getConfig'),

  setSplitPlatform: (pane: PaneId, platform: PlatformId) => ipcRenderer.invoke('split:setPlatform', pane, platform),
  setPanePlatform: (paneId: string, platform: PlatformId) => ipcRenderer.invoke('split:setPanePlatform', paneId, platform),

  setFocusedPane: (pane: PaneId) => ipcRenderer.invoke('split:setFocus', pane),

  setSplitBounds: (bounds: SplitBounds) => ipcRenderer.invoke('split:setBounds', bounds),
  setMultiPaneBounds: (bounds: Record<string, ContentBounds>) => ipcRenderer.invoke('split:setMultiBounds', bounds),

  onSplitConfigChange: (callback: (config: SplitConfig) => void) => {

    const handler = (_: any, config: SplitConfig) => callback(config);

    ipcRenderer.on('split:configChanged', handler);

    return () => {

      ipcRenderer.removeListener('split:configChanged', handler);

    };

  },

  // Navigation
  navigate: (url: string) => ipcRenderer.invoke('nav:navigate', url),
  goBack: () => ipcRenderer.invoke('nav:goBack'),
  goForward: () => ipcRenderer.invoke('nav:goForward'),
  reload: () => ipcRenderer.invoke('nav:reload'),
  stopLoading: () => ipcRenderer.invoke('nav:stop'),
  openExternal: (url: string) => ipcRenderer.invoke('nav:openExternal', url),
  getNavigationState: () => ipcRenderer.invoke('nav:getState'),
  getPageMetadata: (paneId?: string) => ipcRenderer.invoke('nav:getPageMeta', paneId),
  onNavigationStateChange: (callback: (state: NavigationState) => void) => {
    const handler = (_: any, state: NavigationState) => callback(state);
    ipcRenderer.on('nav:stateChanged', handler);
    return () => {
      ipcRenderer.removeListener('nav:stateChanged', handler);
    };
  },

  // Session & Auth
  getSessionStatus: (platform?: PlatformId) => ipcRenderer.invoke('session:getStatus', platform),
  clearPlatformSession: (platform: PlatformId) => ipcRenderer.invoke('session:clear', platform),
  clearAllCache: () => ipcRenderer.invoke('session:clearCache'),
  openLoginModal: (platform: PlatformId) => ipcRenderer.invoke('session:loginModal', platform),
  onSessionStatusChange: (callback: (statuses: Record<PlatformId, PlatformSessionStatus>) => void) => {
    const handler = (_: any, statuses: Record<PlatformId, PlatformSessionStatus>) => callback(statuses);
    ipcRenderer.on('session:statusChanged', handler);
    return () => {
      ipcRenderer.removeListener('session:statusChanged', handler);
    };
  },

  // Bookmarks & History
  getBookmarks: () => ipcRenderer.invoke('storage:getBookmarks'),
  addBookmark: (item: Omit<BookmarkItem, 'id' | 'createdAt'>) => ipcRenderer.invoke('storage:addBookmark', item),
  removeBookmark: (id: string) => ipcRenderer.invoke('storage:removeBookmark', id),
  getHistory: () => ipcRenderer.invoke('storage:getHistory'),
  clearHistory: () => ipcRenderer.invoke('storage:clearHistory'),
  removeHistoryItem: (id: string) => ipcRenderer.invoke('storage:removeHistoryItem', id),

  // Settings & Theme
  getSettings: () => ipcRenderer.invoke('storage:getSettings'),
  respondCloseDialog: (action: 'exit' | 'tray' | 'cancel', remember: boolean) => ipcRenderer.send('closeDialog:respond', action, remember),
  updateSettings: (settings: Partial<AppSettings>) => ipcRenderer.invoke('storage:updateSettings', settings),
  onThemeChange: (callback: (theme: ThemeId) => void) => {
    const handler = (_: any, theme: ThemeId) => callback(theme);
    ipcRenderer.on('theme:changed', handler);
    return () => {
      ipcRenderer.removeListener('theme:changed', handler);
    };
  },

  // Software Overwrite Updates
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadAndInstallUpdate: (url?: string) => ipcRenderer.invoke('updater:download', url),
  openReleasePage: (url?: string) => ipcRenderer.invoke('updater:openReleasePage', url),
  getAppVersion: () => ipcRenderer.invoke('updater:getVersion'),
  onUpdateProgress: (callback: (progress: { percent: number; transferred: number; total: number }) => void) => {
    const handler = (_: any, progress: { percent: number; transferred: number; total: number }) => callback(progress);
    ipcRenderer.on('updater:download-progress', handler);
    return () => {
      ipcRenderer.removeListener('updater:download-progress', handler);
    };
  },

  // Window Controls
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  maximizeWindow: () => ipcRenderer.invoke('window:maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  onMaximizeChange: (callback: (isMax: boolean) => void) => {
    const handler = (_: any, isMax: boolean) => callback(isMax);
    ipcRenderer.on('window:maximizeChanged', handler);
    return () => {
      ipcRenderer.removeListener('window:maximizeChanged', handler);
    };
  },
  exitFullscreen: () => ipcRenderer.invoke('window:exitFullscreen'),
  isFullscreen: () => ipcRenderer.invoke('window:isFullscreen'),
  onFullscreenChange: (callback: (isFs: boolean) => void) => {
    const handler = (_: any, isFs: boolean) => callback(isFs);
    ipcRenderer.on('window:fullscreenChanged', handler);
    return () => {
      ipcRenderer.removeListener('window:fullscreenChanged', handler);
    };
  },

  // Single-Item Manual Media Sniffing & Watermark-Free Download (Local Private-Dev Only)
  sniffCurrentMedia: (paneId?: string) => ipcRenderer.invoke('media:sniff', paneId),
  startMediaDownload: (request: MediaDownloadRequest) => ipcRenderer.invoke('media:download', request),
  getBinaryStatus: () => ipcRenderer.invoke('media:getBinaryStatus'),
  installBinaries: () => ipcRenderer.invoke('media:installBinaries'),
  cancelMediaDownload: (taskId: string) => ipcRenderer.invoke('media:cancel', taskId),
  chooseDownloadDirectory: () => ipcRenderer.invoke('media:chooseDownloadDir'),
  setDownloadDirectory: (dir: string | null) => ipcRenderer.invoke('media:setDownloadDir', dir),
  openDownloadFolder: (targetPath?: string) => ipcRenderer.invoke('media:openFolder', targetPath),
  getDownloadHistory: () => ipcRenderer.invoke('media:getHistory'),
  clearDownloadHistory: () => ipcRenderer.invoke('media:clearHistory'),
  removeDownloadHistoryItem: (id: string) => ipcRenderer.invoke('media:removeHistoryItem', id),
  retryDownload: (id: string) => ipcRenderer.invoke('media:retryDownload', id),
  openDownloadedFile: (filePath: string) => ipcRenderer.invoke('media:openFile', filePath),
  onMediaDownloadProgress: (callback: (task: MediaDownloadTask) => void) => {
    const handler = (_: any, task: MediaDownloadTask) => callback(task);
    ipcRenderer.on('media:downloadProgress', handler);
    return () => {
      ipcRenderer.removeListener('media:downloadProgress', handler);
    };
  },
};

contextBridge.exposeInMainWorld('triVideoAPI', api);

