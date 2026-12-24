import { app, ipcMain, BrowserWindow, shell } from 'electron';
import { PlatformManager } from './platform-manager';
import { SessionManager } from './session-manager';
import { StorageManager } from './storage';
import { PLATFORM_CONFIGS } from './platform-config';
import type { AppUpdater } from './updater';
import type { MediaDownloader } from './media-downloader';
import {
  PlatformId,
  ViewMode,
  ContentBounds,
  AppSettings,
  BookmarkItem,
  LayoutMode,
  PaneId,
  SplitBounds,
  MediaDownloadRequest,
} from '../types';

export function registerIpcHandlers(
  mainWindow: BrowserWindow,
  platformManager: PlatformManager,
  sessionManager: SessionManager,
  storageManager: StorageManager
): { ensureMediaDownloader: () => MediaDownloader } {
  // Single-roundtrip bootstrap state for fast renderer startup
  ipcMain.handle('app:getBootstrap', async () => {
    return {
      platforms: platformManager.getPlatformConfigs(),
      settings: storageManager.getBootstrapSettings(),
      isMaximized: platformManager.getIsFullscreen()
        ? platformManager.getWasMaximizedBeforeFullscreen()
        : mainWindow.isMaximized(),
      splitConfig: platformManager.getSplitConfig(),
    };
  });
  // Platform & View Management
  ipcMain.handle('platform:switch', async (_, platform: PlatformId) => {
    return platformManager.switchPlatform(platform);
  });

  ipcMain.handle('platform:openInPlatform', async (_, platform: PlatformId, url: string, paneId?: string) => {
    return platformManager.openUrlInPlatform(platform, url, paneId);
  });

  ipcMain.handle('platform:getActive', async () => {
    return platformManager.getActivePlatform();
  });

  ipcMain.handle('platform:getConfigs', async () => {
    return platformManager.getPlatformConfigs();
  });

  ipcMain.handle('platform:setBounds', async (_, bounds: ContentBounds) => {
    platformManager.setContentBounds(bounds);
  });

  ipcMain.handle('platform:setViewMode', async (_, mode: ViewMode) => {
    platformManager.setViewMode(mode);
  });

  ipcMain.handle('platform:setDrawerReserve', async (_, widthPx: number) => {
    platformManager.setDrawerReserveWidth(widthPx);
  });

  ipcMain.handle('platform:setVisible', async (_, visible: boolean) => {
    platformManager.setPlatformViewVisible(visible);
  });

  ipcMain.handle('platform:searchAll', async (_, query: string) => {
    return platformManager.searchAllPlatforms(query);
  });

  ipcMain.handle('platform:searchActive', async (_, query: string) => {
    return platformManager.searchActivePlatforms(query);
  });

  ipcMain.handle('platform:releaseBackground', async () => {
    return platformManager.releaseBackgroundViews();
  });

  ipcMain.handle('app:getMemoryUsage', async () => {
    return platformManager.getMemoryUsageInfo();
  });

  // Split-Screen Layout Management
  ipcMain.handle('layout:setMode', async (_, mode: LayoutMode) => {
    return platformManager.setLayoutMode(mode);
  });

  ipcMain.handle('layout:getMode', async () => {
    return platformManager.getLayoutMode();
  });

  ipcMain.handle('split:getConfig', async () => {
    return platformManager.getSplitConfig();
  });

  ipcMain.handle('split:setPlatform', async (_, pane: PaneId, platform: PlatformId) => {
    return platformManager.setSplitPlatform(pane, platform);
  });

  ipcMain.handle('split:setPanePlatform', async (_, paneId: string, platform: PlatformId) => {
    return platformManager.setPanePlatform(paneId, platform);
  });

  ipcMain.handle('split:setFocus', async (_, pane: PaneId) => {
    platformManager.setFocusedPane(pane);
  });

  ipcMain.handle('split:setBounds', async (_, bounds: SplitBounds) => {
    platformManager.setSplitBounds(bounds);
  });

  ipcMain.handle('split:setMultiBounds', async (_, bounds: Record<string, ContentBounds>) => {
    platformManager.setMultiPaneBounds(bounds);
  });

  // Navigation
  ipcMain.handle('nav:navigate', async (_, url: string) => {
    platformManager.navigate(url);
  });

  ipcMain.handle('nav:goBack', async () => {
    platformManager.goBack();
  });

  ipcMain.handle('nav:goForward', async () => {
    platformManager.goForward();
  });

  ipcMain.handle('nav:reload', async () => {
    platformManager.reload();
  });

  ipcMain.handle('nav:stop', async () => {
    platformManager.stopLoading();
  });

  ipcMain.handle('nav:openExternal', async (_, url?: string) => {
    platformManager.openExternal(url);
  });

  ipcMain.handle('nav:getState', async () => {
    return platformManager.getNavigationState();
  });

  ipcMain.handle('nav:getPageMeta', async (_, paneId?: string) => {
    return platformManager.extractActivePageMeta(paneId);
  });

  // Session & Authentication
  ipcMain.handle('session:getStatus', async (_, platform?: PlatformId) => {
    if (platform) {
      return { [platform]: await sessionManager.getSessionStatus(platform) };
    }
    return sessionManager.getAllSessionStatuses();
  });

  ipcMain.handle('session:clear', async (_, platform: PlatformId) => {
    await sessionManager.clearSession(platform);
    platformManager.reload();
  });

  ipcMain.handle('session:clearCache', async () => {
    await sessionManager.clearAllCache();
  });

  ipcMain.handle('session:loginModal', async (_, platform: PlatformId) => {
    const config = PLATFORM_CONFIGS[platform];
    if (config) {
      platformManager.switchPlatform(platform, { skipHomeLoad: true });
      platformManager.navigate(config.loginUrl);
    }
  });

  // Bookmarks & History
  ipcMain.handle('storage:getBookmarks', async () => {
    return storageManager.getBookmarks();
  });

  ipcMain.handle('storage:addBookmark', async (_, item: Omit<BookmarkItem, 'id' | 'createdAt'>) => {
    return storageManager.addBookmark(item);
  });

  ipcMain.handle('storage:removeBookmark', async (_, id: string) => {
    return storageManager.removeBookmark(id);
  });

  ipcMain.handle('storage:getHistory', async () => {
    return storageManager.getHistory();
  });

  ipcMain.handle('storage:clearHistory', async () => {
    storageManager.clearHistory();
  });

  ipcMain.handle('storage:removeHistoryItem', async (_, id: string) => {
    return storageManager.removeHistoryItem(id);
  });

  // Settings
  ipcMain.handle('storage:getSettings', async () => {
    return storageManager.getSettings();
  });

  ipcMain.handle('storage:updateSettings', async (_, partial: Partial<AppSettings>) => {
    const updated = storageManager.updateSettings(partial);
    if (updated.enabledPlatformIds) {
      platformManager.updateEnabledPlatforms(updated.enabledPlatformIds);
    }
    if (partial.theme) {
      platformManager.syncThemeBackground(updated.theme);
    }
    return updated;
  });

  // Software Overwrite Updates (lazy loaded)
  let appUpdater: AppUpdater | null = null;
  const getAppUpdater = (): AppUpdater => {
    if (!appUpdater) {
      const { AppUpdater: AppUpdaterCls } = require('./updater') as typeof import('./updater');
      appUpdater = new AppUpdaterCls(mainWindow);
    }
    return appUpdater;
  };

  ipcMain.handle('updater:check', async () => {
    return getAppUpdater().checkForUpdates();
  });

  ipcMain.handle('updater:download', async (_, url?: string) => {
    return getAppUpdater().downloadAndInstall(url);
  });

  ipcMain.handle('updater:openReleasePage', async (_, url?: string) => {
    shell.openExternal(url || 'https://github.com/krantjohn/trivideo/releases');
  });

  ipcMain.handle('updater:getVersion', async () => {
    try {
      return app.getVersion();
    } catch {
      return '1.5.0';
    }
  });

  // Single-Item Manual Media Sniffing & Watermark-Free Download (Local Private-Dev Only)
  let mediaDownloader: MediaDownloader | null = null;
  let mediaInitTimer: NodeJS.Timeout | null = null;
  const getMediaDownloader = (): MediaDownloader => {
    if (mediaInitTimer) {
      clearTimeout(mediaInitTimer);
      mediaInitTimer = null;
    }
    if (!mediaDownloader) {
      const { MediaDownloader: MediaDownloaderCls } = require('./media-downloader') as typeof import('./media-downloader');
      mediaDownloader = new MediaDownloaderCls(mainWindow, platformManager, sessionManager, { storageManager });
    }
    return mediaDownloader;
  };

  mediaInitTimer = setTimeout(() => {
    mediaInitTimer = null;
    if (!mainWindow.isDestroyed()) {
      getMediaDownloader();
    }
  }, 800);
  if (typeof mediaInitTimer.unref === 'function') {
    mediaInitTimer.unref();
  }

  ipcMain.handle('media:sniff', async (_, paneId?: string) => {
    return getMediaDownloader().sniffCurrentMedia(paneId);
  });

  ipcMain.handle('media:download', async (_, request: MediaDownloadRequest) => {
    return getMediaDownloader().startMediaDownload(request);
  });

  ipcMain.handle('media:getBinaryStatus', async () => {
    return getMediaDownloader().getBinaryStatus();
  });

  ipcMain.handle('media:installBinaries', async () => {
    return getMediaDownloader().installBinaries();
  });

  ipcMain.handle('media:openFolder', async (_, targetPath?: string) => {
    return getMediaDownloader().openDownloadFolder(targetPath);
  });

  ipcMain.handle('media:cancel', async (_, taskId: string) => {
    return getMediaDownloader().cancelMediaDownload(taskId);
  });

  ipcMain.handle('media:chooseDownloadDir', async () => {
    return getMediaDownloader().chooseDownloadDirectory();
  });

  ipcMain.handle('media:setDownloadDir', async (_, dir: string | null) => {
    return getMediaDownloader().setDownloadDirectory(dir);
  });

  ipcMain.handle('media:getHistory', async () => {
    return getMediaDownloader().getDownloadHistory();
  });

  ipcMain.handle('media:clearHistory', async () => {
    getMediaDownloader().clearDownloadHistory();
  });

  ipcMain.handle('media:removeHistoryItem', async (_, id: string) => {
    return getMediaDownloader().removeDownloadHistoryItem(id);
  });

  ipcMain.handle('media:retryDownload', async (_, id: string) => {
    return getMediaDownloader().retryDownload(id);
  });

  ipcMain.handle('media:openFile', async (_, filePath: string) => {
    return getMediaDownloader().openDownloadedFile(filePath);
  });

  // Window Controls
  ipcMain.handle('window:minimize', async () => {
    mainWindow.minimize();
  });

  ipcMain.handle('window:maximize', async () => {
    if (platformManager.getIsFullscreen()) {
      platformManager.exitFullScreen();
      return;
    }
    if (mainWindow.isMaximized()) {
      mainWindow.unmaximize();
    } else {
      mainWindow.maximize();
    }
  });

  ipcMain.handle('window:close', async () => {
    mainWindow.close();
  });

  ipcMain.handle('window:isMaximized', async () => {
    if (platformManager.getIsFullscreen()) {
      return platformManager.getWasMaximizedBeforeFullscreen();
    }
    return mainWindow.isMaximized();
  });

  ipcMain.handle('window:exitFullscreen', async () => {
    platformManager.exitFullScreen();
  });

  ipcMain.handle('window:isFullscreen', async () => {
    return platformManager.getIsFullscreen();
  });

  // Setup Push Listeners
  platformManager.setNavChangeCallback((state) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('nav:stateChanged', state);
    }
  });

  platformManager.setFullscreenChangeCallback((isFullscreen) => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:fullscreenChanged', isFullscreen);
    }
  });

  mainWindow.on('maximize', () => {
    if (!mainWindow.isDestroyed()) {
      if (!platformManager.getIsFullscreen()) {
        mainWindow.webContents.send('window:maximizeChanged', true);
      }
      platformManager.updateViewPlacement();
    }
  });

  mainWindow.on('unmaximize', () => {
    if (!mainWindow.isDestroyed()) {
      if (!platformManager.getIsFullscreen()) {
        mainWindow.webContents.send('window:maximizeChanged', false);
      }
      platformManager.updateViewPlacement();
    }
  });

  let resizePlacementTimer: NodeJS.Timeout | null = null;
  mainWindow.on('resize', () => {
    if (resizePlacementTimer) clearTimeout(resizePlacementTimer);
    resizePlacementTimer = setTimeout(() => {
      resizePlacementTimer = null;
      platformManager.updateViewPlacement();
    }, 16);
    if (typeof resizePlacementTimer.unref === 'function') {
      resizePlacementTimer.unref();
    }
  });

  return {
    ensureMediaDownloader: getMediaDownloader,
  };
}
