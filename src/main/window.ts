import { BrowserWindow, app } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import { ThemeId } from '../types';

const THEME_BG_COLORS: Record<string, string> = {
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
}): BrowserWindow {
  const themeKey = options?.theme || 'dark';
  const backgroundColor = THEME_BG_COLORS[themeKey] || '#121316';

  const mainWindow = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 650,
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
