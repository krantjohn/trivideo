import { BrowserWindow, app, screen } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { ThemeId, WindowBounds } from '../types';
import type { StorageManager } from './storage';

const DEFAULT_WINDOW_WIDTH = 1440;
const DEFAULT_WINDOW_HEIGHT = 900;
const MIN_WINDOW_WIDTH = 1024;
const MIN_WINDOW_HEIGHT = 650;

export interface DisplayWorkAreaLike {
  workArea: { x: number; y: number; width: number; height: number };
}

/**
 * Computes safe initial BrowserWindow bounds from persisted settings,
 * clamping sizes to the active display work area and discarding off-screen coordinates
 * (e.g. when a previously connected monitor was detached).
 */
export function resolveInitialWindowBounds(
  saved?: WindowBounds | null,
  displays: DisplayWorkAreaLike[] = [],
  minWidth: number = MIN_WINDOW_WIDTH,
  minHeight: number = MIN_WINDOW_HEIGHT
): { width: number; height: number; x?: number; y?: number; isMaximized: boolean } {
  if (!saved || !Number.isFinite(saved.width) || !Number.isFinite(saved.height)) {
    return { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT, isMaximized: false };
  }

  let width = Math.max(minWidth, Math.round(saved.width));
  let height = Math.max(minHeight, Math.round(saved.height));
  const isMaximized = Boolean(saved.isMaximized);

  const hasSavedPos =
    typeof saved.x === 'number' &&
    typeof saved.y === 'number' &&
    Number.isFinite(saved.x) &&
    Number.isFinite(saved.y);

  if (displays.length === 0) {
    return hasSavedPos
      ? { width, height, x: Math.round(saved.x!), y: Math.round(saved.y!), isMaximized }
      : { width, height, isMaximized };
  }

  if (hasSavedPos) {
    const sx = Math.round(saved.x!);
    const sy = Math.round(saved.y!);
    let matchedDisplay: DisplayWorkAreaLike | null = null;
    let bestOverlapArea = 0;

    for (const d of displays) {
      const wa = d.workArea;
      const overlapX = Math.max(0, Math.min(sx + width, wa.x + wa.width) - Math.max(sx, wa.x));
      const overlapY = Math.max(0, Math.min(sy + height, wa.y + wa.height) - Math.max(sy, wa.y));
      const minVisX = Math.min(120, width);
      const minVisY = Math.min(80, height);
      if (overlapX >= minVisX && overlapY >= minVisY) {
        const area = overlapX * overlapY;
        if (area > bestOverlapArea) {
          bestOverlapArea = area;
          matchedDisplay = d;
        }
      }
    }

    if (matchedDisplay) {
      const wa = matchedDisplay.workArea;
      width = Math.min(width, Math.max(minWidth, wa.width));
      height = Math.min(height, Math.max(minHeight, wa.height));
      const maxTopY = wa.y + Math.max(0, wa.height - 80);
      const clampedY = Math.max(wa.y, Math.min(sy, maxTopY));
      const minLeftX = wa.x - Math.max(0, width - 120);
      const maxLeftX = wa.x + Math.max(0, wa.width - 120);
      const clampedX = Math.max(minLeftX, Math.min(sx, maxLeftX));
      return { width, height, x: clampedX, y: clampedY, isMaximized };
    }
  }

  // Fallback when position is missing or offscreen: fit within primary display and let OS center
  const primaryWa = displays[0].workArea;
  width = Math.min(width, Math.max(minWidth, primaryWa.width));
  height = Math.min(height, Math.max(minHeight, primaryWa.height));
  return { width, height, isMaximized };
}

/**
 * Tracks normal (unmaximized, non-fullscreen) window size & position as well as maximized state
 * and persists them safely via StorageManager without overwriting normal bounds with maximized/fullscreen sizes.
 */
export function attachWindowBoundsPersistence(
  mainWindow: BrowserWindow,
  storageManager: Pick<StorageManager, 'getSettings' | 'updateSettingsDeferred' | 'flushSync'>,
  options?: {
    isHtmlFullscreen?: () => boolean;
    getWasMaximizedBeforeFullscreen?: () => boolean;
  }
): () => void {
  const initialSaved = storageManager.getSettings().windowBounds;
  let lastNormalBounds: WindowBounds = initialSaved
    ? { ...initialSaved }
    : { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT, isMaximized: false };

  const captureAndSave = (flushImmediate: boolean) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (storageManager.getSettings().rememberWindowSize === false) return;

    const inHtmlFs = Boolean(options?.isHtmlFullscreen?.() || mainWindow.isFullScreen());
    const isMax = inHtmlFs
      ? Boolean(options?.getWasMaximizedBeforeFullscreen?.() ?? lastNormalBounds.isMaximized)
      : mainWindow.isMaximized();
    const isMin = typeof mainWindow.isMinimized === 'function' ? mainWindow.isMinimized() : false;

    if (!isMin && !isMax && !inHtmlFs) {
      const b = mainWindow.getBounds();
      if (b && b.width >= 400 && b.height >= 300) {
        lastNormalBounds = {
          width: Math.max(MIN_WINDOW_WIDTH, Math.round(b.width)),
          height: Math.max(MIN_WINDOW_HEIGHT, Math.round(b.height)),
          x: Math.round(b.x),
          y: Math.round(b.y),
          isMaximized: false,
        };
      }
    } else if (!inHtmlFs && isMax && typeof (mainWindow as any).getNormalBounds === 'function') {
      try {
        const nb = (mainWindow as any).getNormalBounds();
        if (nb && nb.width >= 400 && nb.height >= 300) {
          lastNormalBounds = {
            width: Math.max(MIN_WINDOW_WIDTH, Math.round(nb.width)),
            height: Math.max(MIN_WINDOW_HEIGHT, Math.round(nb.height)),
            x: Math.round(nb.x),
            y: Math.round(nb.y),
            isMaximized: true,
          };
        }
      } catch {
        // Ignore if platform does not support getNormalBounds
      }
    }

    const nextBounds: WindowBounds = {
      width: lastNormalBounds.width,
      height: lastNormalBounds.height,
      ...(typeof lastNormalBounds.x === 'number' && typeof lastNormalBounds.y === 'number'
        ? { x: lastNormalBounds.x, y: lastNormalBounds.y }
        : {}),
      isMaximized: isMax,
    };

    storageManager.updateSettingsDeferred({ windowBounds: nextBounds });
    if (flushImmediate) {
      storageManager.flushSync();
    }
  };

  const onResizeOrMove = () => captureAndSave(false);
  const onStateChange = () => captureAndSave(false);
  const onClose = () => captureAndSave(true);

  mainWindow.on('resize', onResizeOrMove);
  mainWindow.on('move', onResizeOrMove);
  mainWindow.on('maximize', onStateChange);
  mainWindow.on('unmaximize', onStateChange);
  mainWindow.on('close', onClose);

  return () => {
    if (!mainWindow.isDestroyed()) {
      mainWindow.removeListener('resize', onResizeOrMove);
      mainWindow.removeListener('move', onResizeOrMove);
      mainWindow.removeListener('maximize', onStateChange);
      mainWindow.removeListener('unmaximize', onStateChange);
      mainWindow.removeListener('close', onClose);
    }
  };
}

export const THEME_BG_COLORS: Record<string, string> = {
  dark: '#121316',
  light: '#f6f7fa',
  cat: '#fdf6ee',
  cyberpunk: '#090714',
  forest: '#0d1613',
  sunset: '#150f1b',
  nordic: '#12151b',
  sakura: '#fff5f8',
  adventure: '#1e110a',
  system: '#121316',
};

export function loadMainWindow(
  mainWindow: BrowserWindow,
  options?: { theme?: ThemeId; sidebarCollapsed?: boolean }
): void {
  const query: Record<string, string> = {};
  if (options?.theme) {
    query.theme = options.theme;
  }
  if (typeof options?.sidebarCollapsed === 'boolean') {
    query.collapsed = options.sidebarCollapsed ? '1' : '0';
  }
  const qs = new URLSearchParams(query).toString();

  const devServerUrl =
    process.env.VITE_DEV_SERVER_URL || (process.env.NODE_ENV === 'development' ? 'http://localhost:5173' : null);
  const localHtml = path.join(__dirname, '../renderer/index.html');

  if (devServerUrl) {
    const targetUrl = qs ? `${devServerUrl}${devServerUrl.includes('?') ? '&' : '?'}${qs}` : devServerUrl;
    mainWindow.loadURL(targetUrl).catch(() => {
      if (fs.existsSync(localHtml)) {
        mainWindow.loadFile(localHtml, qs ? { query } : undefined);
      }
    });
  } else if (fs.existsSync(localHtml)) {
    mainWindow.loadFile(localHtml, qs ? { query } : undefined);
  }
}

export function createMainWindow(options?: {
  theme?: ThemeId;
  sidebarCollapsed?: boolean;
  autoLoad?: boolean;
  windowBounds?: WindowBounds;
  rememberWindowSize?: boolean;
}): BrowserWindow {
  const themeKey = options?.theme || 'dark';
  const backgroundColor = THEME_BG_COLORS[themeKey] || '#121316';

  let displays: DisplayWorkAreaLike[] = [];
  try {
    if (screen && typeof screen.getAllDisplays === 'function') {
      displays = screen.getAllDisplays();
    }
  } catch {
    displays = [];
  }

  const resolvedBounds =
    options?.rememberWindowSize !== false
      ? resolveInitialWindowBounds(options?.windowBounds, displays)
      : { width: DEFAULT_WINDOW_WIDTH, height: DEFAULT_WINDOW_HEIGHT, isMaximized: false };

  const mainWindow = new BrowserWindow({
    width: resolvedBounds.width,
    height: resolvedBounds.height,
    ...(typeof resolvedBounds.x === 'number' && typeof resolvedBounds.y === 'number'
      ? { x: resolvedBounds.x, y: resolvedBounds.y }
      : {}),
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    title: '同画',
    frame: false, // Custom frameless window for sleek native desktop look
    backgroundColor,
    show: false, // Don't show until ready-to-show to prevent white flash
    icon: path.join(__dirname, '../../resources/icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
    },
  });

  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (resolvedBounds.isMaximized && !mainWindow.isMaximized()) {
      mainWindow.maximize();
    }
  });

  // Lock down main window navigation to prevent remote website hijacking of the privileged renderer
  mainWindow.webContents.on('will-navigate', (event, url) => {
    const isDev = process.env.NODE_ENV === 'development' || !app.isPackaged;
    if (url.startsWith('file:') || (isDev && url.startsWith('http://localhost:5173'))) {
      return;
    }
    event.preventDefault();
  });

  if (options?.autoLoad !== false) {
    loadMainWindow(mainWindow, options);
  }

  return mainWindow;
}
