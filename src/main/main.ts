import { app, BrowserWindow } from 'electron';
import * as fs from 'fs';
import * as path from 'path';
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
  // Global main-process error safety net: log to userData/logs/main.log instead of showing a fatal dialog
  const logDir = path.join(app.getPath('userData'), 'logs');
  try { fs.mkdirSync(logDir, { recursive: true }); } catch {}
  const logFile = path.join(logDir, 'main-error.log');
  const writeCrashLog = (kind: string, err: unknown) => {
    try {
      const msg = err instanceof Error ? `${err.stack || err.message}` : String(err);
      fs.appendFileSync(logFile, `[${new Date().toISOString()}] [${kind}] ${msg}\n`);
    } catch {}
  };
  process.on('uncaughtException', (err) => {
    writeCrashLog('uncaughtException', err);
    console.error('[Main] Uncaught exception:', err);
  });
  process.on('unhandledRejection', (reason) => {
    writeCrashLog('unhandledRejection', reason);
    console.error('[Main] Unhandled rejection:', reason);
  });

  const { setupSecurityPolicies } = require('./security') as typeof import('./security');

  app.on('second-instance', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  // Apply Chromium network, GPU stability & cache performance switches early (before app.whenReady)
  // 1. Disable QUIC/HTTP3 to prevent UDP handshake stalls behind local HTTP proxies & domestic CDNs
  app.commandLine.appendSwitch('disable-quic');
  // 2. Disable Chrome background service traffic competing for proxy/network sockets
  app.commandLine.appendSwitch('disable-background-networking');
  // 3. Disable DirectComposition on Windows using the REAL Chromium switch (--disable-direct-composition).
  //    Empirically verified via chrome://gpu on Intel UHD + RTX 4060 (Win11 24H2):
  //    - --disable_direct_composition=1 (underscore) is ignored -> DirectComposition stays true -> MPO overlay black/gray frames.
  //    - --use-angle=gl disables D3D11VideoDecoder and breaks HEVC/H.265.
  //    - --disable-direct-composition (hyphen) sets DirectComposition=false & Overlays=false while keeping
  //      ANGLE D3D11 hardware video decode (HEVC/VP9/H.264) intact.
  if (process.platform === 'win32') {
    app.commandLine.appendSwitch('disable-direct-composition');
  }
  // 4. Disable Win32 native occlusion heuristics & experimental GPU backends
  app.commandLine.appendSwitch(
    'disable-features',
    'CalculateNativeWinOcclusion,Vulkan,UseSkiaGraphite'
  );
  // 5. Cache caps sized for modern SPA video apps (Douyin alone loads ~150 JS chunks on cold start)
  app.commandLine.appendSwitch('disk-cache-size', String(512 * 1024 * 1024));
  app.commandLine.appendSwitch('media-cache-size', String(256 * 1024 * 1024));

  // Hardware acceleration toggle (requires restart to apply; effective from next launch)
  // Pre-seed flag file so main process can read it synchronously before ready
  try {
    const settingsFile = path.join(app.getPath('userData'), 'trivideo-data.json');
    if (fs.existsSync(settingsFile)) {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf-8'));
      if (raw?.settings?.hardwareAcceleration === false) {
        app.disableHardwareAcceleration();
      }
    }
  } catch {}

  // Apply security policies early
  setupSecurityPolicies();

  const createAppSession = (): void => {
    const { StorageManager: StorageCls } = require('./storage') as typeof import('./storage');
    const { SessionManager: SessionCls } = require('./session-manager') as typeof import('./session-manager');
    const { createMainWindow, loadMainWindow, attachWindowBoundsPersistence } =
      require('./window') as typeof import('./window');
    const { PlatformManager: PlatformCls } = require('./platform-manager') as typeof import('./platform-manager');
    const { registerIpcHandlers } = require('./ipc-handlers') as typeof import('./ipc-handlers');
    const { attachCloseToTrayBehavior } = require('./window-lifecycle') as typeof import('./window-lifecycle');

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

    attachCloseToTrayBehavior({
      mainWindow,
      storageManager,
      platformManager,
      onQuitRequested: () => {
        // Trigger real quit through app.quit() so clearCacheOnExit / flushSync logic runs cleanly
        app.quit();
      },
    });

    const { ensureMediaDownloader } = registerIpcHandlers(
      mainWindow,
      platformManager,
      sessionManager,
      storageManager
    );
    // PERF: Start active platform network fetch IMMEDIATELY in parallel with UI renderer load.
    // Previously we waited for mainWindow 'ready-to-show' (or 450ms timer) before loadInitialViews(),
    // which serialized UI paint + remote JS download and delayed Douyin first video by 0.5~2s.
    const startInitialPlatformLoad = () => {
      try {
        ensureMediaDownloader();
      } catch {}
      platformManager?.loadInitialViews();
    };
    startInitialPlatformLoad();

    // Load renderer UI immediately
    loadMainWindow(mainWindow, {
      theme: initialSettings.theme,
      sidebarCollapsed: initialSettings.sidebarCollapsed,
    });
  };

  app.whenReady().then(() => {
    createAppSession();

    // Explicit app menu role for reliable Quit (Ctrl+Q / File->Quit) bypassing close-to-tray prompt
    const { Menu } = require('electron') as typeof import('electron');
    const appMenu = Menu.buildFromTemplate([
      {
        label: '同画',
        submenu: [
          { label: '显示窗口', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } } },
          { type: 'separator' },
          { label: '退出同画', accelerator: 'Ctrl+Q', role: 'quit' },
        ],
      },
    ]);
    Menu.setApplicationMenu(appMenu);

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

  let isQuitting = false;
  app.on('before-quit', (e) => {
    storageManager?.flushSync();
    const settings = storageManager?.getSettings();
    if (!isQuitting && settings?.clearCacheOnExit) {
      e.preventDefault();
      isQuitting = true;
      sessionManager?.clearAllCache().finally(() => app.quit());
    }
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
