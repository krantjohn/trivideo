import { ipcMain, BrowserWindow, shell } from 'electron';
import { PlatformManager } from './platform-manager';
import { SessionManager } from './session-manager';
import { StorageManager } from './storage';
import { PLATFORM_CONFIGS } from './platform-config';
import { AppUpdater } from './updater';
import { MediaDownloader } from './media-downloader';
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
): void {
  // Platform & View Management
  ipcMain.handle('platform:switch', async (_, platform: PlatformId) => {
    return platformManager.switchPlatform(platform);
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

  ipcMain.handle('platform:setVisible', async (_, visible: boolean) => {
    platformManager.setPlatformViewVisible(visible);
  });

  ipcMain.handle('platform:searchAll', async (_, query: string) => {
    return platformManager.searchAllPlatforms(query);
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

  ipcMain.handle('nav:getPageMeta', async () => {
    return platformManager.extractActivePageMeta();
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
      platformManager.switchPlatform(platform);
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
    return updated;
  });

  // Software Overwrite Updates
  const appUpdater = new AppUpdater(mainWindow);

  ipcMain.handle('updater:check', async () => {
    return appUpdater.checkForUpdates();
  });

  ipcMain.handle('updater:download', async (_, url?: string) => {
    return appUpdater.downloadAndInstall(url);
  });

  ipcMain.handle('updater:openReleasePage', async (_, url?: string) => {
    shell.openExternal(url || 'https://github.com/krantjohn/trivideo/releases');
  });

  ipcMain.handle('updater:getVersion', async () => {
    return appUpdater.getCurrentVersion();
  });

  // Single-Item Manual Media Sniffing & Watermark-Free Download (Local Private-Dev Only)
  const mediaDownloader = new MediaDownloader(mainWindow, platformManager, sessionManager);

  ipcMain.handle('media:sniff', async (_, paneId?: string) => {
    return mediaDownloader.sniffCurrentMedia(paneId);
  });

  ipcMain.handle('media:download', async (_, request: MediaDownloadRequest) => {
    return mediaDownloader.startMediaDownload(request);
  });

  ipcMain.handle('media:getBinaryStatus', async () => {
    return mediaDownloader.getBinaryStatus();
  });

  ipcMain.handle('media:installBinaries', async () => {
    return mediaDownloader.installBinaries();
  });

  ipcMain.handle('media:openFolder', async (_, targetPath?: string) => {
    return mediaDownloader.openDownloadFolder(targetPath);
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

  mainWindow.on('resize', () => {
    platformManager.updateViewPlacement();
  });

  mainWindow.on('move', () => {
    platformManager.updateViewPlacement();
  });
}
