import { app, BrowserWindow, Tray, Menu, dialog, nativeImage } from 'electron';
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
    // Keep video playing in background (mute if user enabled muteOnBackground)
    try {
      if (storageManager.getSettings().muteOnBackground) {
        platformManager?.invalidateVisibleViews();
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
      const res = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: '关闭窗口',
        message: '你想要退出程序，还是保留在后台继续播放？',
        detail: '选择「保留后台」后，窗口会隐藏到右下角系统托盘，视频和音乐可以继续播放。你可以随时在「设置 → 通用」中修改此行为。',
        buttons: ['退出程序', '保留后台', '取消'],
        defaultId: 0,
        cancelId: 2,
        checkboxLabel: '记住我的选择，下次直接执行',
        checkboxChecked: false,
      });

      if (res.response === 2) {
        return; // cancel — do nothing
      }
      const action: CloseAction = res.response === 1 ? 'tray' : 'exit';
      if (res.checkboxChecked) {
        storageManager.updateSettings({ closeAction: action });
      }
      if (action === 'tray') hideToTray();
      else performQuit();
    } catch (e) {
      // Fallback safe behavior if dialog failed: just hide to tray
      hideToTray();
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
