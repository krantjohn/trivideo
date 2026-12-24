import { app, BrowserWindow, Tray, Menu, dialog, nativeImage, ipcMain } from 'electron';
import * as path from 'path';
import type { StorageManager } from './storage';
import type { PlatformManager } from './platform-manager';

export type CloseAction = 'ask' | 'exit' | 'tray';

/**
 * Decides what to do when mainWindow 'close' fires.
 * Pure decision helper for testability:
 * - Explicit app quit (tray menu, Ctrl+Q, before-quit, updater) -> 'quit'
 * - closeAction === 'exit' -> 'quit'
 * - closeAction === 'tray' -> 'minimize-to-tray'
 * - closeAction === 'ask' -> 'prompt'
 */
export function resolveCloseBehavior(
  closeAction: CloseAction | undefined,
  isExplicitQuit: boolean
): 'quit' | 'minimize-to-tray' | 'prompt' {
  if (isExplicitQuit) return 'quit';
  if (closeAction === 'exit') return 'quit';
  if (closeAction === 'tray') return 'minimize-to-tray';
  return 'prompt';
}

export interface CloseBehaviorDeps {
  mainWindow: BrowserWindow;
  storageManager: StorageManager;
  platformManager?: PlatformManager | null;
  onQuitRequested?: () => void;
}

export function attachCloseToTrayBehavior(deps: CloseBehaviorDeps): {
  requestQuit: () => void;
  restoreWindow: () => void;
  isQuitting: () => boolean;
  dispose: () => void;
} {
  const { mainWindow, storageManager, platformManager, onQuitRequested } = deps;
  let tray: Tray | null = null;
  let quitting = false;
  let promptOpen = false;

  const iconPath = path.join(__dirname, '../../resources/icon.png');

  const ensureTray = (): void => {
    if (tray && !tray.isDestroyed()) return;
    try {
      const img = nativeImage.createFromPath(iconPath);
      tray = new Tray(img.isEmpty() ? iconPath : img.resize({ width: 32, height: 32 }));
      tray.setToolTip('同画 (TongHua)');
      const contextMenu = Menu.buildFromTemplate([
        { label: '显示同画窗口', click: () => restoreWindow() },
        { type: 'separator' },
        {
          label: '退出程序',
          click: () => {
            requestQuit();
          },
        },
      ]);
      tray.setContextMenu(contextMenu);
      tray.on('click', () => restoreWindow());
      tray.on('double-click', () => restoreWindow());
    } catch (err) {
      console.warn('[CloseBehavior] Failed to create tray icon:', err);
    }
  };

  const removeTray = (): void => {
    if (tray && !tray.isDestroyed()) {
      try { tray.destroy(); } catch {}
    }
    tray = null;
  };

  const restoreWindow = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
    try { platformManager?.setPlatformViewVisible(true); } catch {}
    removeTray();
  };

  const hideToTray = (): void => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    ensureTray();
    // Auto-pause playback and free idle background renderers before hiding to tray
    try {
      if (platformManager && typeof (platformManager as any).suspendForTray === 'function') {
        (platformManager as any).suspendForTray();
      } else {
        platformManager?.pauseAllMediaPlayback?.();
      }
    } catch {}
    mainWindow.hide();
  };

  const performQuit = (): void => {
    quitting = true;
    removeTray();
    if (onQuitRequested) onQuitRequested();
    else app.quit();
  };

  const requestQuit = (): void => {
    performQuit();
  };

  const showFirstTimePrompt = async (): Promise<void> => {
    if (promptOpen || mainWindow.isDestroyed()) return;
    promptOpen = true;

    try {
      // Themed custom modal window (opaque rounded card, uses app CSS theme variables — never jarring white OS box)
      const theme = storageManager.getSettings().theme || 'dark';
      const wb = mainWindow.getContentBounds();
      const cardW = 400;
      const cardH = 318;
      const centerX = Math.round(wb.x + (wb.width - cardW) / 2);
      const centerY = Math.round(wb.y + (wb.height - cardH) / 2);

      const res = await new Promise<{ action: 'exit' | 'tray' | 'cancel'; remember: boolean }>((resolve) => {
        let settled = false;
        const dlg = new BrowserWindow({
          parent: mainWindow,
          modal: true,
          frame: false,
          transparent: false,
          backgroundColor: '#1e1f24',
          resizable: false,
          movable: true,
          minimizable: false,
          maximizable: false,
          closable: true,
          skipTaskbar: true,
          alwaysOnTop: false,
          show: false,
          width: cardW,
          height: cardH,
          x: centerX,
          y: centerY,
          icon: path.join(__dirname, '../../resources/icon.ico'),
          webPreferences: {
            preload: path.join(__dirname, '../preload/index.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });

        const finish = (action: 'exit' | 'tray' | 'cancel', remember: boolean) => {
          if (settled) return;
          settled = true;
          resolve({ action, remember });
        };

        const handler = (e: Electron.IpcMainInvokeEvent, action: 'exit' | 'tray' | 'cancel', remember: boolean) => {
          // Only accept responses originating from THIS dialog window
          if (!dlg.isDestroyed() && e.sender !== dlg.webContents) return;
          cleanupIpc();
          finish(action, remember);
          if (!dlg.isDestroyed()) {
            dlg.removeAllListeners('close');
            dlg.close();
          }
        };

        ipcMain.on('closeDialog:respond', handler);
        const cleanupIpc = () => ipcMain.removeListener('closeDialog:respond', handler);
        dlg.on('closed', cleanupIpc);
        dlg.on('closed', () => {
          finish('cancel', false);
        });
        dlg.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
        dlg.once('ready-to-show', () => {
          if (!dlg.isDestroyed()) {
            dlg.show();
            dlg.focus();
          }
        });
        dlg.loadFile(path.join(__dirname, '../renderer/index.html'), {
          query: { dialog: 'close-confirm', theme },
        }).catch(() => {
          finish('cancel', false);
          if (!dlg.isDestroyed()) dlg.close();
        });
      });

      if (res.action === 'cancel') return;
      if (res.remember) {
        storageManager.updateSettings({ closeAction: res.action });
      }
      if (res.action === 'tray') hideToTray();
      else performQuit();
    } catch {
      // Fallback to native dialog only if custom window fails unexpectedly
      try {
        const r = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          title: '关闭窗口',
          message: '你想要退出程序，还是保留在后台继续播放？',
          buttons: ['退出程序', '保留后台', '取消'],
          defaultId: 0,
          cancelId: 2,
        });
        if (r.response === 1) hideToTray();
        else if (r.response === 0) performQuit();
      } catch {
        hideToTray();
      }
    } finally {
      promptOpen = false;
    }
  };

  const onClose = (e: Electron.Event) => {
    const settings = storageManager.getSettings();
    const behavior = resolveCloseBehavior(settings.closeAction, quitting);
    if (behavior === 'quit') return; // Allow close

    e.preventDefault();
    if (behavior === 'minimize-to-tray') {
      hideToTray();
    } else {
      showFirstTimePrompt().catch(() => {});
    }
  };

  mainWindow.on('close', onClose);
  app.on('before-quit', () => {
    // Explicit quit via app.quit() (menu, Ctrl+Q, updater, process kill) -> bypass prompt
    quitting = true;
  });

  return {
    requestQuit,
    restoreWindow,
    isQuitting: () => quitting,
    dispose: () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.removeListener('close', onClose);
      removeTray();
    },
  };
}
