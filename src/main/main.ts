import { app, BrowserWindow } from 'electron';
import type { StorageManager } from './storage';
import type { SessionManager } from './session-manager';
import type { PlatformManager } from './platform-manager';

let mainWindow: BrowserWindow | null = null;
let platformManager: PlatformManager | null = null;
let sessionManager: SessionManager | null = null;
let storageManager: StorageManager | null = null;

// Single instance lock first: second instances exit immediately before loading heavy modules
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  const { setupSecurityPolicies } = require('./security') as typeof import('./security');

  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });

  // Apply Chromium network, GPU stability & cache performance switches early (before app.whenReady)
  // 1. Disable QUIC/HTTP3 to prevent UDP handshake stalls behind local HTTP proxies & domestic CDNs
  app.commandLine.appendSwitch('disable-quic');
  // 2. Disable Chrome background service traffic competing for proxy/network sockets
  app.commandLine.appendSwitch('disable-background-networking');
  // 3. On Windows, disable DirectComposition via Chromium's underscore GPU driver workaround flag:
  //    - Hyphenated --disable-direct-composition does not exist in Chromium 130 (silently ignored).
  //    - --use-angle=gl disables D3D11VideoDecoder and drops HEVC/H.265 (hev1/hvc1) support completely,
  //      breaking Douyin H.265 video streams ("不支持的音频/视频格式").
  //    - --disable_direct_composition=1 keeps ANGLE D3D11 + full hardware video decode (H.264/HEVC/VP9/AV1/AAC)
  //      while setting directComposition=false & supportsOverlays=false, preventing child WebContentsView
  //      video-scrolling frame drop (#121316) and WaitForGetOffsetInRange GPU state errors.
  if (process.platform === 'win32') {
    app.commandLine.appendSwitch('disable_direct_composition', '1');
  }
  // 4. Disable Win32 native occlusion heuristics & experimental GPU backends
  app.commandLine.appendSwitch(
    'disable-features',
    'CalculateNativeWinOcclusion,Vulkan,UseSkiaGraphite'
  );
  // 5. Cap per-partition HTTP/media cache so SimpleCache indices stay fast and lean
  app.commandLine.appendSwitch('disk-cache-size', String(150 * 1024 * 1024));
  app.commandLine.appendSwitch('media-cache-size', String(100 * 1024 * 1024));

  // Apply security policies early
  setupSecurityPolicies();

  const createAppSession = (): void => {
    const { StorageManager: StorageCls } = require('./storage') as typeof import('./storage');
    const { SessionManager: SessionCls } = require('./session-manager') as typeof import('./session-manager');
    const { createMainWindow, loadMainWindow, attachWindowBoundsPersistence } =
      require('./window') as typeof import('./window');
    const { PlatformManager: PlatformCls } = require('./platform-manager') as typeof import('./platform-manager');
    const { registerIpcHandlers } = require('./ipc-handlers') as typeof import('./ipc-handlers');

    if (!storageManager) storageManager = new StorageCls();
    if (!sessionManager) sessionManager = new SessionCls();

    const initialSettings = storageManager.getSettings();
    mainWindow = createMainWindow({
      theme: initialSettings.theme,
      sidebarCollapsed: initialSettings.sidebarCollapsed,
      windowBounds: initialSettings.windowBounds,
      rememberWindowSize: initialSettings.rememberWindowSize,
      autoLoad: false,
    });
    platformManager = new PlatformCls(mainWindow, sessionManager, storageManager, {
      deferInitialLoad: true,
    });
    attachWindowBoundsPersistence(mainWindow, storageManager, {
      isHtmlFullscreen: () => Boolean(platformManager?.getIsFullscreen()),
      getWasMaximizedBeforeFullscreen: () => Boolean(platformManager?.getWasMaximizedBeforeFullscreen()),
    });

    const { ensureMediaDownloader } = registerIpcHandlers(
      mainWindow,
      platformManager,
      sessionManager,
      storageManager
    );

    // Load renderer UI first with IPC handlers already registered
    loadMainWindow(mainWindow, {
      theme: initialSettings.theme,
      sidebarCollapsed: initialSettings.sidebarCollapsed,
    });

    // Start media sniffer & active platform WebContentsView load right after first window paint
    // so mainWindow shows immediately without renderer/module startup contention.
    let startedInitialPlatformLoad = false;
    const startInitialPlatformLoad = () => {
      if (startedInitialPlatformLoad) return;
      startedInitialPlatformLoad = true;
      if (!mainWindow || mainWindow.isDestroyed()) return;
      ensureMediaDownloader();
      platformManager?.loadInitialViews();
    };

    mainWindow.once('ready-to-show', () => {
      setImmediate(startInitialPlatformLoad);
    });
    const fallbackTimer = setTimeout(startInitialPlatformLoad, 450);
    if (typeof fallbackTimer.unref === 'function') {
      fallbackTimer.unref();
    }
  };

  app.whenReady().then(() => {
    createAppSession();

    app.on('child-process-gone', (_event, details) => {
      if (details.type === 'GPU') {
        console.warn(`[Main] GPU process exited (${details.reason}); recovering active platform views`);
        platformManager?.recoverFromGpuCrash();
      }
    });

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createAppSession();
      }
    });
  });

  app.on('before-quit', () => {
    storageManager?.flushSync();
  });

  app.on('window-all-closed', () => {
    storageManager?.flushSync();
    if (platformManager) {
      platformManager.destroy();
    }
    if (process.platform !== 'darwin') {
      app.quit();
    }
  });
}
