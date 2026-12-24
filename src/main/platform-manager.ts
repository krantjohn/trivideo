import { BrowserWindow, WebContentsView, shell } from 'electron';
import { PLATFORM_CONFIGS, isUrlAllowedForPlatform, getPlatformForUrl } from './platform-config';
import { SessionManager } from './session-manager';
import { StorageManager } from './storage';
import { THEME_BG_COLORS } from './window';
import {
  PlatformId,
  PlatformConfig,
  NavigationState,
  ContentBounds,
  ViewMode,
  BatchSearchResult,
  LayoutMode,
  PaneId,
  SplitConfig,
  SplitBounds,
  PaneInfo,
  ThemeId,
} from '../types';

class LazyPlatformViewsMap extends Map<PlatformId, WebContentsView> {
  private resolver: (platform: PlatformId) => WebContentsView | undefined;

  constructor(resolver: (platform: PlatformId) => WebContentsView | undefined) {
    super();
    this.resolver = resolver;
  }

  public getRaw(key: PlatformId): WebContentsView | undefined {
    return super.get(key);
  }

  public override get(key: PlatformId): WebContentsView | undefined {
    const existing = super.get(key);
    if (existing) return existing;
    return this.resolver(key);
  }
}

export class PlatformManager {
  private mainWindow: BrowserWindow;
  private sessionManager: SessionManager;
  private storageManager: StorageManager;
  private activePlatform: PlatformId = 'bilibili';
  private viewMode: ViewMode = 'platform';
  private platformViews: LazyPlatformViewsMap;
  private loadedInitialUrl: Set<PlatformId> = new Set();
  private bootstrappingDeferred: boolean = false;
  private lastAdaptiveZoom: Map<PlatformId, number> = new Map();
  private lastBiliWidth: number = -1;
  private lastViewPlacement: Map<
    PlatformId,
    {
      attached: boolean;
      visible: boolean;
      muted: boolean;
      bgThrottled: boolean;
      x: number;
      y: number;
      width: number;
      height: number;
    }
  > = new Map();
  private currentBounds: ContentBounds = { x: 240, y: 56, width: 1200, height: 844 };
  private onNavChangeCallback?: (state: NavigationState) => void;
  private navErrors: Map<PlatformId, { errorCode: number; errorDescription: string }> = new Map();
  private platformViewVisible: boolean = true;
  private drawerReserveWidth: number = 0;
  private isFullscreen: boolean = false;
  private wasMaximizedBeforeFullscreen: boolean = false;
  private onFullscreenChangeCallback?: (isFullscreen: boolean) => void;
  private enabledPlatformIds: PlatformId[] = ['bilibili', 'douyin', 'xiaohongshu', 'youtube', 'kuaishou'];

  // Split-screen & Multi-panel management
  private layoutMode: LayoutMode = 'single';
  private panes: PaneInfo[] = [
    { id: 'pane-1', platform: 'bilibili' },
    { id: 'pane-2', platform: 'youtube' },
    { id: 'pane-3', platform: 'douyin' },
    { id: 'pane-4', platform: 'kuaishou' },
  ];
  private focusedPaneId: string = 'pane-1';
  private leftPlatform: PlatformId = 'bilibili';
  private rightPlatform: PlatformId = 'youtube';
  private focusedPane: PaneId = 'left';
  private splitRatio: number = 0.5;
  private horizontalRatio: number = 0.5;

  private singleBounds: ContentBounds = { x: 240, y: 56, width: 1200, height: 844 };
  private leftBounds: ContentBounds = { x: 240, y: 94, width: 595, height: 806 };
  private rightBounds: ContentBounds = { x: 845, y: 94, width: 595, height: 806 };
  private paneBounds: Map<string, ContentBounds> = new Map();

  private preFullscreenLayoutMode: LayoutMode = 'single';
  private fullscreenPlatform: PlatformId | null = null;
  private onSplitConfigChangeCallback?: (config: SplitConfig) => void;
  private lastPlatformUrls: Map<PlatformId, string> = new Map();
  private viewLastHiddenAt: Map<PlatformId, number> = new Map();
  private idleCleanupTimer: NodeJS.Timeout | null = null;

  constructor(
    mainWindow: BrowserWindow,
    sessionManager: SessionManager,
    storageManager: StorageManager,
    options?: { deferInitialLoad?: boolean }
  ) {
    this.mainWindow = mainWindow;
    this.sessionManager = sessionManager;
    this.storageManager = storageManager;
    this.bootstrappingDeferred = Boolean(options?.deferInitialLoad);
    this.platformViews = new LazyPlatformViewsMap((p) => this.createViewIfValid(p));

    const savedSettings = this.storageManager.getSettings();
    if (savedSettings.sidebarCollapsed) {
      this.singleBounds = { x: 68, y: 56, width: 1372, height: 844 };
      this.currentBounds = { ...this.singleBounds };
    }
    if (savedSettings.enabledPlatformIds && savedSettings.enabledPlatformIds.length > 0) {
      this.enabledPlatformIds = [...savedSettings.enabledPlatformIds];
    }
    if (savedSettings.lastPlatform && PLATFORM_CONFIGS[savedSettings.lastPlatform] && this.enabledPlatformIds.includes(savedSettings.lastPlatform)) {
      this.activePlatform = savedSettings.lastPlatform;
    } else if (this.enabledPlatformIds.length > 0) {
      this.activePlatform = this.enabledPlatformIds[0];
    }

    if (savedSettings.splitConfig) {
      if (savedSettings.splitConfig.splitRatio >= 0.2 && savedSettings.splitConfig.splitRatio <= 0.8) {
        this.splitRatio = savedSettings.splitConfig.splitRatio;
      }
      if (
        savedSettings.splitConfig.horizontalRatio &&
        savedSettings.splitConfig.horizontalRatio >= 0.2 &&
        savedSettings.splitConfig.horizontalRatio <= 0.8
      ) {
        this.horizontalRatio = savedSettings.splitConfig.horizontalRatio;
      }
      if (savedSettings.splitConfig.panes && Array.isArray(savedSettings.splitConfig.panes)) {
        for (const sp of savedSettings.splitConfig.panes) {
          const match = this.panes.find((p) => p.id === sp.id);
          if (match && this.enabledPlatformIds.includes(sp.platform)) {
            match.platform = sp.platform;
          }
        }
      }
      if (this.enabledPlatformIds.includes(savedSettings.splitConfig.leftPlatform)) {
        this.panes[0].platform = savedSettings.splitConfig.leftPlatform;
        this.leftPlatform = savedSettings.splitConfig.leftPlatform;
      }
      if (
        this.enabledPlatformIds.includes(savedSettings.splitConfig.rightPlatform) &&
        savedSettings.splitConfig.rightPlatform !== this.leftPlatform
      ) {
        this.panes[1].platform = savedSettings.splitConfig.rightPlatform;
        this.rightPlatform = savedSettings.splitConfig.rightPlatform;
      }
      if (savedSettings.splitConfig.focusedPaneId) {
        this.focusedPaneId = savedSettings.splitConfig.focusedPaneId;
      } else if (savedSettings.splitConfig.focusedPane) {
        this.focusedPaneId = savedSettings.splitConfig.focusedPane === 'right' ? 'pane-2' : 'pane-1';
      }
    }
    this.ensureValidPanes();

    if (savedSettings.platformSetupCompleted === false) {
      this.platformViewVisible = false;
    }

    this.initViews();
    this.setupWindowListeners();
    this.updateViewPlacement();
    this.startIdleCleanupTimer();
  }

  private startIdleCleanupTimer(): void {
    if (this.idleCleanupTimer) return;
    this.idleCleanupTimer = setInterval(() => {
      const memorySaver = this.storageManager.getSettings().memorySaver !== false;
      if (!memorySaver) {
        this.pruneIdleBackgroundViews(30 * 60_000, 4, 30 * 60_000);
        return;
      }
      // Smart memory saver: keep only the most recently used hidden platform warm for 3 minutes
      // (fast switch-back to Douyin); release other hidden platforms after 60s idle.
      this.pruneIdleBackgroundViews(3 * 60_000, 1, 60_000);
    }, 15_000);
    if (typeof this.idleCleanupTimer.unref === 'function') {
      this.idleCleanupTimer.unref();
    }
  }

  private ensureValidPanes(): void {
    const enabled = [...this.enabledPlatformIds];
    const defaultList: PlatformId[] = ['bilibili', 'youtube', 'douyin', 'kuaishou', 'xiaohongshu'];

    if (!this.panes || this.panes.length < 4) {
      this.panes = [
        { id: 'pane-1', platform: 'bilibili' },
        { id: 'pane-2', platform: 'youtube' },
        { id: 'pane-3', platform: 'douyin' },
        { id: 'pane-4', platform: 'kuaishou' },
      ];
    }

    const usedPlatforms = new Set<PlatformId>();
    for (let i = 0; i < this.panes.length; i++) {
      const pane = this.panes[i];
      if (enabled.includes(pane.platform) && !usedPlatforms.has(pane.platform)) {
        usedPlatforms.add(pane.platform);
      } else {
        const available = enabled.find((p) => !usedPlatforms.has(p));
        if (available) {
          pane.platform = available;
          usedPlatforms.add(available);
        } else {
          pane.platform = enabled[i % enabled.length] || defaultList[i] || 'bilibili';
        }
      }
    }

    this.leftPlatform = this.panes[0].platform;
    this.rightPlatform = this.panes[1].platform;

    const visible = this.getVisiblePanes();
    const isFocusedVisible = visible.some(
      (p) =>
        p.id === this.focusedPaneId ||
        (p.id === 'pane-1' && this.focusedPaneId === 'left') ||
        (p.id === 'pane-2' && this.focusedPaneId === 'right')
    );
    if (!isFocusedVisible && visible.length > 0) {
      this.focusedPaneId = visible[0].id;
      this.focusedPane = (this.focusedPaneId === 'pane-1' ? 'left' : this.focusedPaneId === 'pane-2' ? 'right' : this.focusedPaneId) as PaneId;
    }
  }

  public getVisiblePanes(): PaneInfo[] {
    if (this.layoutMode === 'single') {
      return [{ id: 'pane-1', platform: this.activePlatform }];
    }
    if (this.layoutMode === 'split') {
      return this.panes.slice(0, 2);
    }
    if (this.layoutMode === 'triple') {
      return this.panes.slice(0, 3);
    }
    if (this.layoutMode === 'quad') {
      return this.panes.slice(0, 4);
    }
    return this.panes.slice(0, 2);
  }

  public getEffectivePlatform(): PlatformId {
    if (this.layoutMode === 'single') {
      return this.activePlatform;
    }
    const visible = this.getVisiblePanes();
    let target = visible.find((p) => p.id === this.focusedPaneId);
    if (!target && this.focusedPaneId === 'left') target = visible[0];
    if (!target && this.focusedPaneId === 'right') target = visible[1];
    return target ? target.platform : (visible[0]?.platform || this.activePlatform);
  }

  private createViewIfValid(platform: PlatformId): WebContentsView | undefined {
    const config = PLATFORM_CONFIGS[platform];
    if (!config) return undefined;

    const existing = this.platformViews.getRaw(platform);
    if (existing) return existing;

    const ses = this.sessionManager.getSession(platform);

    const view = new WebContentsView({
      webPreferences: {
        session: ses,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        webSecurity: true,
        allowRunningInsecureContent: false,
        spellcheck: false,
        backgroundThrottling: true,
      },
    });

    // Give each WebContentsView an explicit opaque background matching the active theme so
    // Windows compositor focus/layer transitions never bleed transparent black/gray frames
    this.applyViewBackgroundColor(view, this.storageManager.getSettings().theme);

    // Hook navigation and safety events
    this.setupViewEvents(platform, view);

    this.platformViews.set(platform, view);
    return view;
  }

  private ensureView(platform: PlatformId, loadHomeIfNeeded: boolean): WebContentsView | undefined {
    const view = this.createViewIfValid(platform);
    if (!view) return undefined;

    if (loadHomeIfNeeded && !this.loadedInitialUrl.has(platform)) {
      this.loadedInitialUrl.add(platform);
      const config = PLATFORM_CONFIGS[platform];
      const targetUrl = this.lastPlatformUrls.get(platform) || config.homeUrl;
      view.webContents.loadURL(targetUrl).catch((err: any) => {
        if (err?.code !== 'ERR_ABORTED' && err?.errno !== -3) {
          console.warn(`[PlatformManager] Initial load failed for ${platform}:`, err.message);
        }
      });
    }

    return view;
  }

  private initViews(): void {
    if (!this.platformViewVisible) {
      // Onboarding / hidden mode: defer creating heavy WebContentsViews until setup completes
      return;
    }

    const initialPlatforms =
      this.layoutMode === 'single'
        ? [this.activePlatform]
        : this.getVisiblePanes().map((p) => p.platform);

    for (const p of initialPlatforms) {
      this.ensureView(p, !this.bootstrappingDeferred);
    }
  }

  public loadInitialViews(): void {
    this.bootstrappingDeferred = false;
    if (!this.platformViewVisible) {
      return;
    }

    const initialPlatforms =
      this.layoutMode === 'single'
        ? [this.activePlatform]
        : this.getVisiblePanes().map((p) => p.platform);

    for (const p of initialPlatforms) {
      this.ensureView(p, true);
    }
    this.updateViewPlacement();
  }

  private setupWindowListeners(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;

    this.mainWindow.on('blur', () => {
      // Ignore blur caused by focusing our own child overlay window (e.g. DownloadModal overlay)
      setTimeout(() => {
        const focused = (require('electron').BrowserWindow as typeof import('electron').BrowserWindow).getFocusedWindow();
        if (focused && focused !== this.mainWindow && !focused.isDestroyed() && (focused.webContents.getURL() || '').includes('overlay=')) {
          return;
        }
        this.applyBackgroundMuteIfEnabled();
      }, 60);
    });

    this.mainWindow.on('focus', () => {
      if (this.viewMode === 'platform') {
        // Restore intended mute state per placement
        for (const [p, v] of this.platformViews.entries()) {
          if (v.webContents.isDestroyed()) continue;
          const placement = this.lastViewPlacement.get(p);
          if (placement && placement.attached) {
            v.webContents.setAudioMuted(placement.muted);
          }
        }
        if (this.platformViewVisible && !this.mainWindow.isMinimized()) {
          this.invalidateVisibleViews();
          setImmediate(() => this.updateViewPlacement());
        }
      }
    });

    this.mainWindow.on('minimize', () => {
      if (this.storageManager.getSettings().memorySaver !== false) {
        try { this.releaseBackgroundViews(); } catch {}
      }
    });

    this.mainWindow.on('leave-full-screen', () => {
      if (this.isFullscreen) {
        this.handleLeaveFullScreen();
      }
    });

    const resyncWindowSurface = () => {
      if (!this.mainWindow || this.mainWindow.isDestroyed() || this.mainWindow.isMinimized()) return;
      this.lastViewPlacement.clear();
      this.updateViewPlacement();
    };
    this.mainWindow.on('restore', resyncWindowSurface);
    this.mainWindow.on('unmaximize', resyncWindowSurface);
    this.mainWindow.on('show', () => {
      if (this.platformViewVisible) setImmediate(() => this.invalidateVisibleViews());
    });
  }

  private applyBackgroundMuteIfEnabled(): void {
    const settings = this.storageManager.getSettings();
    if (settings.muteOnBackground) {
      const targets = this.getProtectedPlatforms();
      for (const p of targets) {
        const v = this.platformViews.getRaw(p);
        if (v && !v.webContents.isDestroyed()) v.webContents.setAudioMuted(true);
      }
    }
  }

  /**
   * Open an external URL in the system browser ONLY for safe http/https schemes.
   * Custom client schemes (bitbrowser://, snssdk1128://, douyin://, ms-windows-store:, etc.)
   * must be ignored silently so Windows never shows "获取打开此链接的应用" prompts.
   */
  private safeOpenExternal(rawUrl?: string): void {
    if (!rawUrl || typeof rawUrl !== 'string') return;
    try {
      const u = new URL(rawUrl);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        shell.openExternal(rawUrl).catch(() => {});
      }
    } catch {
      // Ignore invalid URLs
    }
  }

  private setupViewEvents(platform: PlatformId, view: WebContentsView): void {
    const wc = view.webContents;
    wc.setMaxListeners(30);

    // Handle new-window / popup safely
    wc.setWindowOpenHandler((details) => {
      const url = details.url;
      try {
        // 1. Check if the URL is allowed for the current platform
        if (isUrlAllowedForPlatform(url, platform)) {
          wc.loadURL(url);
          return { action: 'deny' };
        }

        // 2. Check if the URL belongs to another integrated platform
        const targetPlatform = getPlatformForUrl(url);
        if (targetPlatform && targetPlatform !== platform) {
          this.switchPlatform(targetPlatform);
          this.navigate(url);
          return { action: 'deny' };
        }

        // 3. Otherwise open safely in external system browser (http/https only)
        this.safeOpenExternal(url);
        return { action: 'deny' };
      } catch {
        return { action: 'deny' };
      }
    });

    // Handle in-page top-level navigation safely
    wc.on('will-navigate', (event, url) => {
      try {
        // 1. Check if the URL is allowed for the current platform
        if (isUrlAllowedForPlatform(url, platform)) {
          return;
        }

        // 2. Check if the URL belongs to another integrated platform
        const targetPlatform = getPlatformForUrl(url);
        if (targetPlatform && targetPlatform !== platform) {
          event.preventDefault();
          this.switchPlatform(targetPlatform);
          this.navigate(url);
          return;
        }

        // 3. Otherwise intercept external navigation; only open http(s) in browser, ignore custom app schemes
        event.preventDefault();
        this.safeOpenExternal(url);
      } catch {
        event.preventDefault();
      }
    });

    // Navigation state listeners
    wc.on('did-start-loading', () => {
      this.navErrors.delete(platform);
      if (this.activePlatform === platform) {
        this.emitNavState();
      }
    });

    wc.on('did-stop-loading', () => {
      if (this.activePlatform === platform) {
        this.emitNavState();
        // Record visit history only for active platform viewed by user
        const title = wc.getTitle();
        const url = wc.getURL();
        if (url && !url.startsWith('about:') && !url.startsWith('chrome:')) {
          this.storageManager.addHistory(platform, title || url, url);
        }
      } else if (!this.isPlatformCurrentlyVisible(platform)) {
        // Auto-pause background views that finished loading while hidden so they don't decode video/burn CPU
        wc.executeJavaScript(
          'try { document.querySelectorAll("video, audio").forEach(el => { if (!el.paused) el.pause(); }); } catch(e){}'
        ).catch(() => {});
      }
    });

    wc.on('page-title-updated', () => {
      if (this.activePlatform === platform) {
        this.emitNavState();
      }
    });

    wc.on('did-navigate', (_e, url) => {
      if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        this.lastPlatformUrls.set(platform, url);
      }
      this.navErrors.delete(platform);
      if (this.activePlatform === platform) {
        this.emitNavState();
      }
    });

    wc.on('did-navigate-in-page', (_e, url) => {
      if (url && (url.startsWith('http://') || url.startsWith('https://'))) {
        this.lastPlatformUrls.set(platform, url);
      }
      if (this.activePlatform === platform) {
        this.emitNavState();
      }
    });

    // Crash & hang auto-recovery: never leave a dead gray-black WebContentsView on screen
    wc.on('render-process-gone', (_e, details) => {
      if (details?.reason === 'clean-exit') return;
      console.warn(`[PlatformManager] ${platform} renderer gone (${details?.reason}); recovering view`);
      const wasVisible = this.isPlatformCurrentlyVisible(platform);
      this.releaseSingleView(platform, true);
      if (wasVisible && this.mainWindow && !this.mainWindow.isDestroyed()) {
        setImmediate(() => {
          if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
          this.ensureView(platform, true);
          this.updateViewPlacement();
        });
      }
    });

    wc.on('unresponsive', () => {
      console.warn(`[PlatformManager] ${platform} renderer became unresponsive`);
    });

    wc.on('responsive', () => {
      if (this.isPlatformCurrentlyVisible(platform)) {
        this.lastViewPlacement.delete(platform);
        this.updateViewPlacement();
      }
    });

    wc.on('did-fail-load', (event, errorCode, errorDescription, validatedURL) => {
      if (errorCode === -3) {
        // ABORTED - usually normal redirect or user navigation
        return;
      }
      console.warn(`[${platform}] Page load failed: ${errorCode} ${errorDescription} on ${validatedURL}`);
      this.navErrors.set(platform, { errorCode, errorDescription });
      if (this.activePlatform === platform) {
        this.emitNavState();
      }
    });

    // Responsive adaptation for platforms (especially Bilibili in split screen)
    if (platform === 'bilibili') {
      let lastCssUrl = '';
      const injectBiliStyles = (forceCss: boolean) => {
        const currentUrl = (typeof wc.getURL === 'function' ? wc.getURL() : '') || '';
        const baseDocUrl = currentUrl.split('#')[0];
        const isNewDoc = forceCss || (baseDocUrl !== '' && baseDocUrl !== lastCssUrl);
        if (isNewDoc && typeof (wc as any).insertCSS === 'function') {
          lastCssUrl = baseDocUrl;
          (wc as any).insertCSS(`
            /* TriVideo split-screen adaptive styles for Bilibili (<1160px panes only; wide single-screen uses native desktop layout) */
            @media (max-width: 1159px) {
              html, body {
                min-width: 0 !important;
                max-width: 100% !important;
                overflow-x: auto !important;
              }
              #i_cecream, #app, .bili-layout, .bili-feed4, #biliMainHeader, .bili-header, .video-container-v1, .bpx-player-container {
                max-width: 100% !important;
                min-width: 0 !important;
                box-sizing: border-box !important;
              }
              .bili-header, .bili-header__bar, .bili-header__channel {
                max-width: 100% !important;
                min-width: 0 !important;
              }
              .video-container-v1 {
                display: flex !important;
                flex-wrap: wrap !important;
                justify-content: center !important;
                max-width: 100% !important;
                min-width: 0 !important;
              }
              .video-container-v1 .left-container {
                min-width: 0 !important;
                flex: 1 1 600px !important;
              }
              .video-container-v1 .right-container {
                min-width: 0 !important;
                flex: 0 0 350px !important;
              }
            }
          `).catch(() => {});
        }
        const b = this.getPlatformBounds(platform);
        const needScaledReflow = isNewDoc && PlatformManager.calculateAdaptiveZoomFactor('bilibili', b.width) < 1.0;
        this.applyAdaptiveZoom('bilibili', b.width, needScaledReflow);
      };

      wc.on('dom-ready', () => injectBiliStyles(true));
      wc.on('did-finish-load', () => injectBiliStyles(false));
      wc.on('did-navigate', () => injectBiliStyles(false));
      wc.on('did-navigate-in-page', () => injectBiliStyles(false));
    }

    wc.on('enter-html-full-screen', () => {
      this.handleEnterFullScreen(platform);
    });

    wc.on('leave-html-full-screen', () => {
      this.handleLeaveFullScreen(platform);
    });

    // Multi-pane focus awareness: clicking/focusing inside a WebContentsView pane
    // automatically marks that pane as the last activated pane.
    wc.on('focus', () => {
      if (this.layoutMode !== 'single') {
        const visible = this.getVisiblePanes();
        const pane = visible.find((p) => p.platform === platform);
        if (pane && this.focusedPaneId !== pane.id) {
          this.setFocusedPane(pane.id as PaneId);
        }
      }
    });
  }

  public setNavChangeCallback(cb: (state: NavigationState) => void): void {
    this.onNavChangeCallback = cb;
  }

  private emitNavState(): void {
    if (!this.onNavChangeCallback) return;
    const effective = this.getEffectivePlatform();
    const view = this.platformViews.getRaw(effective);
    if (!view) return;

    const wc = view.webContents;
    const err = this.navErrors.get(effective);
    const state: NavigationState = {
      canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
      canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(),
      isLoading: wc.isLoading(),
      currentUrl: wc.getURL() || PLATFORM_CONFIGS[effective].homeUrl,
      title: wc.getTitle() || PLATFORM_CONFIGS[effective].name,
      hasError: Boolean(err),
      errorCode: err?.errorCode,
      errorDescription: err?.errorDescription,
    };

    this.onNavChangeCallback(state);
  }

  public getNavigationState(): NavigationState {
    const effective = this.getEffectivePlatform();
    const view = this.platformViews.getRaw(effective);
    if (!view) {
      const cfg = PLATFORM_CONFIGS[effective];
      return {
        canGoBack: false,
        canGoForward: false,
        isLoading: false,
        currentUrl: cfg ? cfg.homeUrl : '',
        title: cfg ? cfg.name : '',
      };
    }
    const wc = view.webContents;
    const err = this.navErrors.get(effective);
    return {
      canGoBack: wc.navigationHistory ? wc.navigationHistory.canGoBack() : wc.canGoBack(),
      canGoForward: wc.navigationHistory ? wc.navigationHistory.canGoForward() : wc.canGoForward(),
      isLoading: wc.isLoading(),
      currentUrl: wc.getURL() || PLATFORM_CONFIGS[effective].homeUrl,
      title: wc.getTitle() || PLATFORM_CONFIGS[effective].name,
      hasError: Boolean(err),
      errorCode: err?.errorCode,
      errorDescription: err?.errorDescription,
    };
  }

  public updateEnabledPlatforms(enabledIds: PlatformId[]): void {
    if (!Array.isArray(enabledIds) || enabledIds.length === 0) return;
    this.enabledPlatformIds = [...enabledIds];

    // Check layout downgrade if not enough enabled platforms
    if (this.layoutMode === 'quad' && this.enabledPlatformIds.length < 4) {
      this.layoutMode = this.enabledPlatformIds.length >= 3 ? 'triple' : this.enabledPlatformIds.length >= 2 ? 'split' : 'single';
    } else if (this.layoutMode === 'triple' && this.enabledPlatformIds.length < 3) {
      this.layoutMode = this.enabledPlatformIds.length >= 2 ? 'split' : 'single';
    } else if (this.layoutMode === 'split' && this.enabledPlatformIds.length < 2) {
      this.layoutMode = 'single';
    }

    this.ensureValidPanes();

    if (this.layoutMode === 'single') {
      if (!this.enabledPlatformIds.includes(this.activePlatform)) {
        this.activePlatform = this.enabledPlatformIds[0];
        this.storageManager.updateSettings({ lastPlatform: this.activePlatform });
      }
    }

    this.saveSplitConfig();
    this.emitSplitConfig();
    this.updateViewPlacement();
    this.emitNavState();
  }

  public getEnabledPlatformIds(): PlatformId[] {
    return [...this.enabledPlatformIds];
  }

  // Multi-panel & Split-Screen Layout Controls
  public setLayoutMode(mode: LayoutMode): boolean {
    if (mode === 'split' && this.enabledPlatformIds.length < 2) return false;
    if (mode === 'triple' && this.enabledPlatformIds.length < 3) return false;
    if (mode === 'quad' && this.enabledPlatformIds.length < 4) return false;

    this.bootstrappingDeferred = false;
    this.layoutMode = mode;
    this.ensureValidPanes();

    if (mode === 'single') {
      const effective = this.getEffectivePlatform();
      if (this.enabledPlatformIds.includes(effective)) {
        this.activePlatform = effective;
        this.storageManager.updateSettings({ lastPlatform: effective });
      }
    }

    this.saveSplitConfig();
    this.updateViewPlacement();
    this.emitNavState();
    this.emitSplitConfig();
    return true;
  }

  public getLayoutMode(): LayoutMode {
    return this.layoutMode;
  }

  public getSplitConfig(): SplitConfig {
    const visiblePanes = this.getVisiblePanes();
    return {
      mode: this.layoutMode,
      leftPlatform: this.panes[0]?.platform || 'bilibili',
      rightPlatform: this.panes[1]?.platform || 'youtube',
      focusedPane: (this.focusedPaneId === 'pane-1' ? 'left' : this.focusedPaneId === 'pane-2' ? 'right' : this.focusedPaneId) as PaneId,
      splitRatio: this.splitRatio,
      horizontalRatio: this.horizontalRatio,
      panes: visiblePanes,
      focusedPaneId: this.focusedPaneId,
    };
  }

  public setSplitPlatform(pane: PaneId, platform: PlatformId): boolean {
    let paneId = pane;
    if (pane === 'left') paneId = 'pane-1';
    else if (pane === 'right') paneId = 'pane-2';
    return this.setPanePlatform(paneId, platform);
  }

  public setPanePlatform(paneId: string, platform: PlatformId): boolean {
    if (!PLATFORM_CONFIGS[platform]) return false;
    if (!this.enabledPlatformIds.includes(platform)) return false;

    this.bootstrappingDeferred = false;
    let resolvedId = paneId;
    if (paneId === 'left') resolvedId = 'pane-1';
    else if (paneId === 'right') resolvedId = 'pane-2';

    const visible = this.getVisiblePanes();
    const targetPane = this.panes.find((p) => p.id === resolvedId);
    if (!targetPane) return false;

    // Check if platform is already shown in another visible pane
    const duplicatePane = visible.find((p) => p.id !== resolvedId && p.platform === platform);
    if (duplicatePane) {
      // Shift focus to existing pane displaying this platform
      this.setFocusedPane(duplicatePane.id as PaneId);
      return true;
    }

    targetPane.platform = platform;
    if (resolvedId === 'pane-1') this.leftPlatform = platform;
    if (resolvedId === 'pane-2') this.rightPlatform = platform;

    this.focusedPaneId = resolvedId;
    this.focusedPane = (resolvedId === 'pane-1' ? 'left' : resolvedId === 'pane-2' ? 'right' : resolvedId) as PaneId;

    this.ensureView(platform, true);
    this.saveSplitConfig();
    this.updateViewPlacement();
    this.emitNavState();
    this.emitSplitConfig();
    return true;
  }

  public setFocusedPane(pane: PaneId): void {
    let resolvedId = pane;
    if (pane === 'left') resolvedId = 'pane-1';
    else if (pane === 'right') resolvedId = 'pane-2';

    if (this.focusedPaneId === resolvedId) return;
    this.focusedPaneId = resolvedId;
    this.focusedPane = (resolvedId === 'pane-1' ? 'left' : resolvedId === 'pane-2' ? 'right' : resolvedId) as PaneId;

    this.saveSplitConfig();
    this.updateViewPlacement();
    this.emitNavState();
    this.emitSplitConfig();
  }

  private static isValidBounds(bounds?: ContentBounds | null): bounds is ContentBounds {
    return Boolean(
      bounds &&
        Number.isFinite(bounds.width) &&
        Number.isFinite(bounds.height) &&
        bounds.width >= 50 &&
        bounds.height >= 50
    );
  }

  public setSplitBounds(bounds: SplitBounds): void {
    if (PlatformManager.isValidBounds(bounds.left)) {
      this.leftBounds = bounds.left;
      this.paneBounds.set('pane-1', bounds.left);
      this.paneBounds.set('left', bounds.left);
    }
    if (PlatformManager.isValidBounds(bounds.right)) {
      this.rightBounds = bounds.right;
      this.paneBounds.set('pane-2', bounds.right);
      this.paneBounds.set('right', bounds.right);
    }
    if (bounds.paneBounds) {
      for (const [id, b] of Object.entries(bounds.paneBounds)) {
        if (PlatformManager.isValidBounds(b)) {
          this.paneBounds.set(id, b);
        }
      }
    }
    if (this.layoutMode !== 'single' && !this.isFullscreen) {
      this.updateViewPlacement();
    }
  }

  public setMultiPaneBounds(bounds: Record<string, ContentBounds>): void {
    for (const [id, b] of Object.entries(bounds)) {
      if (PlatformManager.isValidBounds(b)) {
        this.paneBounds.set(id, b);
      }
    }
    if (PlatformManager.isValidBounds(bounds['pane-1'])) {
      this.leftBounds = bounds['pane-1'];
      this.paneBounds.set('left', bounds['pane-1']);
    }
    if (PlatformManager.isValidBounds(bounds['pane-2'])) {
      this.rightBounds = bounds['pane-2'];
      this.paneBounds.set('right', bounds['pane-2']);
    }
    if (this.layoutMode !== 'single' && !this.isFullscreen) {
      this.updateViewPlacement();
    }
  }

  public setSplitRatio(ratio: number): void {
    const clamped = Math.max(0.2, Math.min(0.8, ratio));
    this.splitRatio = clamped;
    this.saveSplitConfig();
    this.emitSplitConfig();
  }

  public setHorizontalRatio(ratio: number): void {
    const clamped = Math.max(0.2, Math.min(0.8, ratio));
    this.horizontalRatio = clamped;
    this.saveSplitConfig();
    this.emitSplitConfig();
  }

  public setSplitConfigChangeCallback(cb: (config: SplitConfig) => void): void {
    this.onSplitConfigChangeCallback = cb;
  }

  private emitSplitConfig(): void {
    if (this.onSplitConfigChangeCallback) {
      this.onSplitConfigChangeCallback(this.getSplitConfig());
    }
    if (this.mainWindow && !this.mainWindow.isDestroyed() && typeof this.mainWindow.webContents?.send === 'function') {
      this.mainWindow.webContents.send('split:configChanged', this.getSplitConfig());
    }
  }

  private saveSplitConfig(): void {
    const sm = this.storageManager as any;
    if (typeof sm.updateSettingsDeferred === 'function') {
      sm.updateSettingsDeferred({ splitConfig: this.getSplitConfig() });
    } else {
      this.storageManager.updateSettings({ splitConfig: this.getSplitConfig() });
    }
  }

  public switchPlatform(platform: PlatformId, options?: { skipHomeLoad?: boolean }): boolean {
    if (!PLATFORM_CONFIGS[platform]) return false;
    if (!this.enabledPlatformIds.includes(platform)) return false;

    this.bootstrappingDeferred = false;
    if (this.isFullscreen) {
      this.exitFullScreen();
    }

    if (this.layoutMode !== 'single') {
      const visible = this.getVisiblePanes();
      const existing = visible.find((p) => p.platform === platform);
      if (existing) {
        this.setFocusedPane(existing.id as PaneId);
        return true;
      }

      let target = this.panes.find((p) => p.id === this.focusedPaneId);
      if (!target && this.focusedPaneId === 'left') target = this.panes[0];
      if (!target && this.focusedPaneId === 'right') target = this.panes[1];
      if (!target) target = this.panes[0];

      target.platform = platform;
      if (target.id === 'pane-1') this.leftPlatform = platform;
      if (target.id === 'pane-2') this.rightPlatform = platform;

      this.ensureView(platform, !options?.skipHomeLoad);
      this.saveSplitConfig();
      this.updateViewPlacement(options?.skipHomeLoad ? { skipHomeFor: platform } : undefined);
      this.emitNavState();
      this.emitSplitConfig();
      return true;
    }

    this.activePlatform = platform;
    this.ensureView(platform, !options?.skipHomeLoad);
    const sm = this.storageManager as any;
    if (typeof sm.updateSettingsDeferred === 'function') {
      sm.updateSettingsDeferred({ lastPlatform: platform });
    } else {
      this.storageManager.updateSettings({ lastPlatform: platform });
    }
    this.updateViewPlacement(options?.skipHomeLoad ? { skipHomeFor: platform } : undefined);
    this.emitNavState();

    const view = this.platformViews.getRaw(platform);
    if (view && this.loadedInitialUrl.has(platform)) {
      const url = view.webContents.getURL();
      const title = view.webContents.getTitle();
      if (url && !url.startsWith('about:') && !url.startsWith('chrome:')) {
        this.storageManager.addHistory(platform, title || url, url);
      }
    }

    return true;
  }

  public setViewMode(mode: ViewMode): void {
    if (this.isFullscreen && mode !== 'platform') {
      this.exitFullScreen();
    }
    this.viewMode = mode;
    this.updateViewPlacement();
  }

  public setContentBounds(bounds: ContentBounds): void {
    if (!PlatformManager.isValidBounds(bounds)) {
      return;
    }
    this.singleBounds = bounds;
    this.currentBounds = bounds;
    if (this.layoutMode === 'single' && !this.isFullscreen) {
      this.updateViewPlacement();
    }
  }

  private getOffscreenPreserveBounds(platform: PlatformId): ContentBounds {
    const b = this.getPlatformBounds(platform);
    return {
      x: -10000,
      y: -10000,
      width: Math.max(320, Math.round(b.width || 1200)),
      height: Math.max(240, Math.round(b.height || 798)),
    };
  }

  private isPlatformCurrentlyVisible(platform: PlatformId): boolean {
    if (!this.platformViewVisible || this.viewMode !== 'platform') return false;
    if (this.isFullscreen) return platform === this.fullscreenPlatform;
    if (this.layoutMode === 'single') return platform === this.activePlatform;
    return this.getVisiblePanes().some((p) => p.platform === platform);
  }

  private applyViewPlacementState(
    platform: PlatformId,
    view: WebContentsView,
    target: {
      attached: boolean;
      visible: boolean;
      muted: boolean;
      bgThrottled: boolean;
      bounds: ContentBounds;
      pauseWhenDetaching?: boolean;
    }
  ): void {
    const contentView = this.mainWindow.contentView;
    const prev = this.lastViewPlacement.get(platform);
    const actualAttached = contentView.children.includes(view);
    const rx = Math.round(target.bounds.x);
    const ry = Math.round(target.bounds.y);
    const rw = Math.max(0, Math.round(target.bounds.width));
    const rh = Math.max(0, Math.round(target.bounds.height));

    if (!prev || prev.muted !== target.muted) {
      view.webContents.setAudioMuted(target.muted);
    }

    if (!prev || prev.bgThrottled !== target.bgThrottled) {
      const wcAny = view.webContents as any;
      if (typeof wcAny.setBackgroundThrottling === 'function') {
        wcAny.setBackgroundThrottling(target.bgThrottled);
      }
    }

    if (target.attached) {
      this.viewLastHiddenAt.delete(platform);
    } else if (!this.viewLastHiddenAt.has(platform)) {
      this.viewLastHiddenAt.set(platform, Date.now());
    }

    if (target.attached && !actualAttached) {
      contentView.addChildView(view);
    } else if (!target.attached && actualAttached) {
      if (target.pauseWhenDetaching) {
        view.webContents
          .executeJavaScript(
            'try { document.querySelectorAll("video, audio").forEach(el => { if (!el.paused) el.pause(); }); } catch(e){}'
          )
          .catch(() => {});
      }
      contentView.removeChildView(view);
    }

    if ((!prev || prev.visible !== target.visible) && typeof (view as any).setVisible === 'function') {
      (view as any).setVisible(target.visible);
    }

    const becameVisible = target.attached && (!actualAttached || prev?.visible === false);
    if (becameVisible || !prev || prev.x !== rx || prev.y !== ry || prev.width !== rw || prev.height !== rh) {
      view.setBounds({ x: rx, y: ry, width: rw, height: rh });
    }
    if (becameVisible) {
      this.invalidateView(view);
      // Deferred repaint nudge: on Windows with disabled DirectComposition, the compositor may skip the first
      // frame after a child view becomes visible again. A second invalidate 120ms later guarantees a fresh frame
      // without detaching/re-creating the view or interrupting video decode.
      setTimeout(() => {
        if (view && !view.webContents.isDestroyed?.()) {
          try { this.invalidateView(view); } catch {}
        }
      }, 120);
    }

    this.lastViewPlacement.set(platform, {
      attached: target.attached,
      visible: target.visible,
      muted: target.muted,
      bgThrottled: target.bgThrottled,
      x: rx,
      y: ry,
      width: rw,
      height: rh,
    });
  }

  public updateViewPlacement(options?: { skipHomeFor?: PlatformId }): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;

    // 1. React modal is visible (Settings, Onboarding, or DownloadModal) -> detach all WebContentsViews
    // Preserve each view's width/height at offscreen (-10000, -10000) so virtualized video swipers
    // (Douyin/Kuaishou) do not fire destructive 0x0 resize events and DOM bounding rects stay valid.
    if (!this.platformViewVisible) {
      for (const [p, view] of this.platformViews.entries()) {
        this.applyViewPlacementState(p, view, {
          attached: false,
          visible: false,
          muted: this.lastViewPlacement.get(p)?.muted ?? false,
          bgThrottled: true,
          bounds: this.getOffscreenPreserveBounds(p),
        });
      }
      return;
    }

    // 2. Fullscreen mode
    if (this.isFullscreen && this.fullscreenPlatform) {
      const winBounds = this.mainWindow.getContentBounds();
      for (const [p, view] of this.platformViews.entries()) {
        if (p === this.fullscreenPlatform) {
          const bounds = { x: 0, y: 0, width: Math.max(0, winBounds.width), height: Math.max(0, winBounds.height) };
          this.applyViewPlacementState(p, view, {
            attached: true,
            visible: true,
            muted: false,
            bgThrottled: false,
            bounds,
          });
          this.applyAdaptiveZoom(p, winBounds.width);
        } else {
          this.applyViewPlacementState(p, view, {
            attached: false,
            visible: false,
            muted: true,
            bgThrottled: true,
            bounds: this.getOffscreenPreserveBounds(p),
          });
        }
      }
      return;
    }

    // 3. Non-platform view modes
    if (this.viewMode !== 'platform') {
      for (const [p, view] of this.platformViews.entries()) {
        this.applyViewPlacementState(p, view, {
          attached: false,
          visible: false,
          muted: true,
          bgThrottled: true,
          bounds: this.getOffscreenPreserveBounds(p),
        });
      }
      return;
    }

    // 4. Single platform mode
    if (this.layoutMode === 'single') {
      const shouldLoadHome = !this.bootstrappingDeferred && options?.skipHomeFor !== this.activePlatform;
      this.ensureView(this.activePlatform, shouldLoadHome);
      for (const [p, view] of this.platformViews.entries()) {
        if (p === this.activePlatform) {
          const effBounds = this.drawerReserveWidth > 0
            ? { ...this.singleBounds, width: Math.max(320, Math.round(this.singleBounds.width - this.drawerReserveWidth)) }
            : this.singleBounds;
          this.applyViewPlacementState(p, view, {
            attached: true,
            visible: true,
            muted: false,
            bgThrottled: false,
            bounds: effBounds,
          });
          this.applyAdaptiveZoom(p, effBounds.width);
        } else {
          this.applyViewPlacementState(p, view, {
            attached: false,
            visible: false,
            muted: true,
            bgThrottled: true,
            bounds: this.getOffscreenPreserveBounds(p),
            pauseWhenDetaching: true,
          });
        }
      }
      return;
    }

    // 5. Multi-panel mode (split, triple, quad)
    const visiblePanes = this.getVisiblePanes();
    const visiblePlatformSet = new Set(visiblePanes.map((p) => p.platform));
    const effectivePlatform = this.getEffectivePlatform();

    // Position and configure visible panes
    for (const pane of visiblePanes) {
      const shouldLoadHome = !this.bootstrappingDeferred && options?.skipHomeFor !== pane.platform;
      const view = this.ensureView(pane.platform, shouldLoadHome);
      if (!view) continue;

      const isFocused = pane.platform === effectivePlatform;
      let bounds = this.paneBounds.get(pane.id);
      if (!bounds) {
        if (pane.id === 'pane-1') bounds = this.leftBounds;
        else if (pane.id === 'pane-2') bounds = this.rightBounds;
        else bounds = this.getOffscreenPreserveBounds(pane.platform);
      }

      this.applyViewPlacementState(pane.platform, view, {
        attached: true,
        visible: true,
        muted: !isFocused,
        bgThrottled: false,
        bounds,
      });
      this.applyAdaptiveZoom(pane.platform, bounds.width);
    }

    // Detach and pause views not present in active layout
    for (const [p, view] of this.platformViews.entries()) {
      if (!visiblePlatformSet.has(p)) {
        this.applyViewPlacementState(p, view, {
          attached: false,
          visible: false,
          muted: true,
          bgThrottled: true,
          bounds: this.getOffscreenPreserveBounds(p),
          pauseWhenDetaching: true,
        });
      }
    }
  }

  public getPlatformBounds(platform: PlatformId): ContentBounds {
    if (this.isFullscreen) {
      if (this.mainWindow && !this.mainWindow.isDestroyed()) {
        const b = this.mainWindow.getContentBounds();
        return { x: 0, y: 0, width: b.width, height: b.height };
      }
      return this.singleBounds;
    }
    if (this.layoutMode === 'single') {
      return this.singleBounds;
    }
    const visiblePanes = this.getVisiblePanes();
    const pane = visiblePanes.find((p) => p.platform === platform);
    if (pane) {
      const b = this.paneBounds.get(pane.id);
      if (b && b.width > 0) return b;
      if (pane.id === 'pane-1') return this.leftBounds;
      if (pane.id === 'pane-2') return this.rightBounds;
      const totalW = this.singleBounds.width || 1200;
      const totalH = this.singleBounds.height || 762;
      const startX = this.singleBounds.x || 240;
      const startY = this.singleBounds.y || 138;
      if (this.layoutMode === 'triple') {
        if (pane.id === 'pane-3') {
          return {
            x: startX + Math.round(totalW * 0.6),
            y: startY + Math.round(totalH * 0.5),
            width: Math.round(totalW * 0.4),
            height: Math.round(totalH * 0.5),
          };
        }
      } else if (this.layoutMode === 'quad') {
        const halfW = Math.round(totalW * 0.5);
        const halfH = Math.round(totalH * 0.5);
        if (pane.id === 'pane-3') return { x: startX, y: startY + halfH, width: halfW, height: halfH };
        if (pane.id === 'pane-4') return { x: startX + halfW, y: startY + halfH, width: halfW, height: halfH };
      }
    }
    return this.singleBounds;
  }

  public static calculateAdaptiveZoomFactor(platform: PlatformId, width: number): number {
    if (platform === 'bilibili') {
      const BILI_BASE_WIDTH = 1160;
      if (width > 0 && width < BILI_BASE_WIDTH) {
        return Math.min(1.0, Math.max(0.25, Math.round((width / BILI_BASE_WIDTH) * 1000) / 1000));
      }
      return 1.0;
    }
    return 1.0;
  }

  public applyAdaptiveZoom(platform: PlatformId, width: number, force: boolean = false): void {
    const view = this.platformViews.getRaw(platform);
    if (!view || !view.webContents) return;
    if (typeof (view.webContents as any).setZoomFactor !== 'function') return;

    const factor = PlatformManager.calculateAdaptiveZoomFactor(platform, width);
    const prevFactor = this.lastAdaptiveZoom.get(platform);
    const roundedWidth = Math.round(width);
    if (!force && prevFactor === factor && (platform !== 'bilibili' || this.lastBiliWidth === roundedWidth)) {
      return;
    }

    this.lastAdaptiveZoom.set(platform, factor);
    if (platform === 'bilibili') {
      this.lastBiliWidth = roundedWidth;
    }

    try {
      (view.webContents as any).setZoomFactor(factor);
    } catch {}

    if (platform === 'bilibili') {
      try {
        view.webContents.executeJavaScript('try { window.dispatchEvent(new Event("resize")); } catch(e){}').catch(() => {});
      } catch {}
    }
  }

  public getPlatformZoomFactor(platform: PlatformId): number {
    const view = this.platformViews.getRaw(platform);
    if (!view || !view.webContents || typeof (view.webContents as any).getZoomFactor !== 'function') {
      return 1.0;
    }
    try {
      return (view.webContents as any).getZoomFactor() || 1.0;
    } catch {
      return 1.0;
    }
  }

  // Visibility and Fullscreen Controls
  public setPlatformViewVisible(visible: boolean): void {
    if (visible) {
      this.bootstrappingDeferred = false;
    }
    if (this.platformViewVisible === visible) return;
    this.platformViewVisible = visible;
    this.updateViewPlacement();
  }

  public setDrawerReserveWidth(widthPx: number): void {
    const clamped = Math.max(0, Math.min(500, Math.round(widthPx || 0)));
    if (this.drawerReserveWidth === clamped) return;
    this.drawerReserveWidth = clamped;
    this.updateViewPlacement();
  }

  public pauseAllMediaPlayback(): void {
    for (const view of this.platformViews.values()) {
      try {
        if (view && !view.webContents.isDestroyed()) {
          view.webContents
            .executeJavaScript(
              'try { document.querySelectorAll("video, audio").forEach(el => { if (!el.paused) el.pause(); }); } catch(e){}'
            )
            .catch(() => {});
        }
      } catch {}
    }
  }

  public getDrawerReserveWidth(): number {
    return this.drawerReserveWidth;
  }

  public isPlatformViewVisible(): boolean {
    return this.platformViewVisible;
  }

  public getIsFullscreen(): boolean {
    return this.isFullscreen;
  }

  public getWasMaximizedBeforeFullscreen(): boolean {
    return this.wasMaximizedBeforeFullscreen;
  }

  public setFullscreenChangeCallback(cb: (isFullscreen: boolean) => void): void {
    this.onFullscreenChangeCallback = cb;
  }

  private emitFullscreenChange(isFullscreen: boolean): void {
    if (this.onFullscreenChangeCallback) {
      this.onFullscreenChangeCallback(isFullscreen);
    }
  }

  public handleEnterFullScreen(platform: PlatformId): void {
    const visible = this.getVisiblePanes();
    const isAllowed =
      this.layoutMode === 'single'
        ? platform === this.activePlatform
        : visible.some((p) => p.platform === platform);

    if (!isAllowed || this.viewMode !== 'platform') {
      return;
    }
    if (this.isFullscreen) return;

    this.wasMaximizedBeforeFullscreen = this.mainWindow.isMaximized();
    this.preFullscreenLayoutMode = this.layoutMode;
    this.fullscreenPlatform = platform;
    this.isFullscreen = true;

    if (!this.mainWindow.isFullScreen()) {
      this.mainWindow.setFullScreen(true);
    }

    this.updateViewPlacement();
    this.emitFullscreenChange(true);
  }

  public handleLeaveFullScreen(platform?: PlatformId): void {
    if (platform && this.fullscreenPlatform && platform !== this.fullscreenPlatform) {
      return;
    }
    if (!this.isFullscreen) return;

    this.isFullscreen = false;
    this.fullscreenPlatform = null;
    this.layoutMode = this.preFullscreenLayoutMode;

    if (this.mainWindow.isFullScreen()) {
      this.mainWindow.setFullScreen(false);
    }

    if (this.wasMaximizedBeforeFullscreen && !this.mainWindow.isMaximized()) {
      this.mainWindow.maximize();
    }

    this.updateViewPlacement();
    this.emitFullscreenChange(false);

    if (!this.mainWindow.isDestroyed() && typeof this.mainWindow.webContents?.send === 'function') {
      this.mainWindow.webContents.send('window:maximizeChanged', this.mainWindow.isMaximized());
    }
  }

  public exitFullScreen(): void {
    if (!this.isFullscreen) return;
    const target = this.fullscreenPlatform || this.getEffectivePlatform();
    const view = this.platformViews.getRaw(target);
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.executeJavaScript(
        'if (document.fullscreenElement) { document.exitFullscreen().catch(() => {}); }'
      ).catch(() => {});
    }
    this.handleLeaveFullScreen();
  }

  public getActivePlatform(): PlatformId {
    return this.activePlatform;
  }

  public getPlatformView(platform: PlatformId): WebContentsView | undefined {
    return this.platformViews.get(platform);
  }

  public resolveTargetPane(requestedPaneId?: string): {
    paneId: string;
    paneLabel: string;
    platform: PlatformId;
    view: WebContentsView | undefined;
  } {
    if (this.layoutMode === 'single') {
      const platform = this.activePlatform;
      return {
        paneId: 'pane-1',
        paneLabel: `单屏 · ${PLATFORM_CONFIGS[platform]?.name || platform}`,
        platform,
        view: this.platformViews.get(platform),
      };
    }

    const visible = this.getVisiblePanes();
    let normalizedId = requestedPaneId || this.focusedPaneId || 'pane-1';
    if (normalizedId === 'left') normalizedId = 'pane-1';
    else if (normalizedId === 'right') normalizedId = 'pane-2';

    let targetIndex = visible.findIndex((p) => p.id === normalizedId);
    if (targetIndex === -1) {
      targetIndex = 0;
    }

    const targetPane = visible[targetIndex] || { id: 'pane-1', platform: this.activePlatform };
    const platform = targetPane.platform;
    const screenNumber = targetIndex + 1;
    return {
      paneId: targetPane.id,
      paneLabel: `屏幕 ${screenNumber} · ${PLATFORM_CONFIGS[platform]?.name || platform}`,
      platform,
      view: this.platformViews.get(platform),
    };
  }

  public getPlatformConfigs(): PlatformConfig[] {
    return Object.values(PLATFORM_CONFIGS);
  }

  // Real metadata extraction for bookmarking
  public async extractActivePageMeta(paneId?: string): Promise<{
    title: string;
    url: string;
    coverUrl?: string;
    author?: string;
    duration?: string;
    platform?: PlatformId;
    isVideoPlaying?: boolean;
  }> {
    let view: WebContentsView | undefined;
    if (paneId && this.layoutMode !== 'single') {
      const normalized = paneId === 'left' ? 'pane-1' : paneId === 'right' ? 'pane-2' : paneId;
      const pane = this.getVisiblePanes().find((p) => p.id === normalized);
      view = pane ? this.platformViews.getRaw(pane.platform) : undefined;
    } else {
      view = this.platformViews.getRaw(this.getEffectivePlatform());
    }
    const platform = this.layoutMode === 'single'
      ? this.activePlatform
      : (this.getVisiblePanes().find((p) => p.id === paneId)?.platform || this.getEffectivePlatform());

    if (!view || view.webContents.isDestroyed?.()) {
      return {
        title: PLATFORM_CONFIGS[platform]?.name || platform,
        url: PLATFORM_CONFIGS[platform]?.homeUrl || '',
        platform,
      };
    }
    const wc = view.webContents;
    const currentUrl = wc.getURL() || PLATFORM_CONFIGS[platform].homeUrl;
    const currentTitle = wc.getTitle() || PLATFORM_CONFIGS[platform].name;

    // DOM script returns ONLY raw strings (no regex literals inside template string -> zero escaping issues).
    const script = `
      (() => {
        let cover = '';
        const ogImg = document.querySelector('meta[property="og:image"]');
        if (ogImg && ogImg.getAttribute('content')) cover = ogImg.getAttribute('content');
        if (!cover) {
          const twImg = document.querySelector('meta[name="twitter:image"]');
          if (twImg) cover = twImg.getAttribute('content') || '';
        }

        // Prefer the slide currently active in Douyin immersive feed (slideList [data-active="true"] or feed-active-video)
        const activeSlide = document.querySelector('[data-e2e="slideList"] [data-active="true"]') ||
                            document.querySelector('[data-e2e="feed-active-video"]') || null;
        const scopeRoot = activeSlide || document;
        const vids = Array.from(scopeRoot.querySelectorAll('video')).filter(v => {
          const r = v.getBoundingClientRect();
          return r.width > 80 && r.height > 80 && r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
        });
        const allVids = vids.length > 0 ? vids : Array.from(document.querySelectorAll('video')).filter(v => {
          const r = v.getBoundingClientRect();
          return r.width > 100 && r.height > 100;
        });
        const activeV = allVids.find(v => !v.paused && v.readyState >= 1) || allVids[0] || null;
        if (!cover && activeV && activeV.poster) cover = activeV.poster;

        // Collect candidate IDs as plain strings (validated & assembled in Node main process)
        let domModalId = '';
        let domNoteId = '';
        if (location.hostname.includes('douyin')) {
          // Priority 1: active slide [data-e2e-vid] or [data-e2e="feed-item"] ancestor with data-e2e-vid
          const vidEl = activeSlide
            ? (activeSlide.getAttribute('data-e2e-vid') ? activeSlide : activeSlide.querySelector('[data-e2e-vid]'))
            : null;
          if (vidEl && vidEl.getAttribute('data-e2e-vid')) domModalId = vidEl.getAttribute('data-e2e-vid');

          // Priority 2: ancestor chain of active video (check data-e2e-vid and links with modal_id / /video/ / aweme_id)
          let cur = (activeV && activeV.closest && activeV.closest('[data-e2e="feed-item"], [data-e2e-vid], .modal-video-container')) || (activeV ? activeV.parentElement : null);
          let d = 0;
          while (cur && d < 10 && !domModalId) {
            if (cur.getAttribute) {
              const a = cur.getAttribute('data-e2e-vid');
              if (a && a.length >= 10 && a.length <= 25) domModalId = a;
            }
            if (!domModalId && cur.querySelectorAll) {
              const links = Array.from(cur.querySelectorAll('a[href]')).slice(0, 15);
              for (const link of links) {
                const h = link.getAttribute('href') || '';
                if (!h || h.indexOf('/user/') !== -1) continue;
                let found = '';
                const idxM = h.indexOf('modal_id=');
                if (idxM >= 0) found = h.slice(idxM + 9).split('&')[0].split('/')[0];
                if (!found) {
                  const idxA = h.indexOf('aweme_id=');
                  if (idxA >= 0) found = h.slice(idxA + 9).split('&')[0].split('/')[0];
                }
                if (!found) {
                  const vi = h.indexOf('/video/');
                  if (vi >= 0) found = h.slice(vi + 7).split(/[?&#]/)[0];
                }
                if (/^\d{10,25}$/.test(found)) { domModalId = found; break; }
              }
            }
            cur = cur.parentElement; d++;
          }

          // Cover fallback: pick a non-avatar image inside active slide (skip avatars & icons)
          if (!cover || cover.indexOf('avatar') !== -1 || cover.indexOf('100x100') !== -1) {
            const imgs = Array.from(scopeRoot.querySelectorAll('img')).map(im => im.getAttribute('src') || '');
            const good = imgs.find(s => s.indexOf('http') === 0 && s.indexOf('avatar') === -1 && s.indexOf('100x100') === -1 && s.indexOf('.ico') === -1);
            if (good) cover = good;
          }
        }
        if (location.hostname.includes('xiaohongshu')) {
          const st = window.__INITIAL_STATE__;
          const nc = (st && st.note && st.note.currentNoteId && st.note.currentNoteId.value) || (st && st.note && st.note.currentNoteId);
          if (typeof nc === 'string' && nc.length === 24) domNoteId = nc;
        }

        let title = (document.querySelector('meta[property="og:title"]')?.getAttribute('content') || '') || document.title;
        const descEl = document.querySelector('[data-e2e="video-desc"], .video-info-detail .title, #detail-title, h1.video-title, .video-title');
        if (descEl && descEl.textContent.trim()) {
          const t = descEl.textContent.trim();
          if (t.length >= 2 && t.length < 200) title = t;
        }

        let author = '';
        const scopedAuthor = activeV && activeV.closest ? activeV.closest('[data-e2e="detail-video"], .modal-video-container')?.querySelector('[data-e2e="video-author-name"]') : null;
        if (scopedAuthor) author = scopedAuthor.textContent?.trim() || '';
        const authorMeta = document.querySelector('meta[name="author"]') || document.querySelector('meta[property="article:author"]');
        if (!author && authorMeta) author = authorMeta.getAttribute('content') || '';
        if (!author) {
          const authorEl = document.querySelector('.up-name, .username, .author-name, [data-e2e="user-title"], [data-e2e="video-author-name"], .user-nickname, ytd-channel-name a, #channel-name a, .profile-user-name, .video-info-name, .kw-author');
          if (authorEl) author = authorEl.textContent?.trim();
        }
        if (author) author = author.replace(/^@/, '').trim();

        let duration = '';
        if (activeV && isFinite(activeV.duration) && activeV.duration > 0) {
          const s = Math.round(activeV.duration);
          duration = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
        }
        if (!duration) {
          const durEl = document.querySelector('.bpx-player-ctrl-time-duration, .xgplayer-time-duration, .ytp-time-duration, .kw-player-duration');
          if (durEl) duration = durEl.textContent?.trim();
        }

        return {
          title, cover, author, duration, domModalId, domNoteId,
          pageUrl: location.href,
          playing: Boolean(activeV && !activeV.paused),
        };
      })()
    `;

    try {
      const result = (await Promise.race([
        wc.executeJavaScript(script),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
      ])) as {
        title?: string; cover?: string; author?: string; duration?: string;
        domModalId?: string; domNoteId?: string; pageUrl?: string; playing?: boolean;
      } | null;

      const liveUrl = result?.pageUrl || currentUrl;
      const canonicalUrl = this.buildCanonicalBookmarkUrl(liveUrl, platform, result?.domModalId, result?.domNoteId);

      const cleanTitle = (result?.title || currentTitle || '')
        .replace(/\s*[-_|]\s*(哔哩哔哩|bilibili|抖音|小红书|YouTube|快手).*$/i, '')
        .trim() || currentTitle;

      return {
        title: cleanTitle,
        url: canonicalUrl,
        coverUrl: result?.cover || undefined,
        author: result?.author || undefined,
        duration: result?.duration || undefined,
        platform,
        isVideoPlaying: Boolean(result?.playing),
      };
    } catch {
      return {
        title: currentTitle,
        url: this.buildCanonicalBookmarkUrl(currentUrl, platform),
        platform,
      };
    }
  }

  public buildCanonicalBookmarkUrl(rawUrl: string, platform: PlatformId, domModalId?: string, domNoteId?: string): string {
    try {
      const u = new URL(rawUrl);
      const sp = u.searchParams;
      if (platform === 'douyin') {
        const candidate = domModalId || sp.get('modal_id') || u.pathname.match(/\/(?:video|note)\/(\d{10,25})/)?.[1] || '';
        if (/^\d{10,25}$/.test(candidate)) return `https://www.douyin.com/video/${candidate}`;
      } else if (platform === 'xiaohongshu') {
        const candidate = sp.get('note_id') || domNoteId || u.pathname.match(/\/(?:explore|search_result)\/([0-9a-fA-F]{24})/)?.[1] || '';
        if (/^[0-9a-fA-F]{24}$/.test(candidate)) return `https://www.xiaohongshu.com/explore/${candidate}`;
      } else if (platform === 'bilibili') {
        const bv = u.pathname.match(/\/video\/(BV[0-9a-zA-Z]+)/i)?.[1] || sp.get('bvid') || '';
        if (bv) {
          const p = sp.get('p');
          return p && /^\d+$/.test(p) && p !== '1'
            ? `https://www.bilibili.com/video/${bv}?p=${p}`
            : `https://www.bilibili.com/video/${bv}`;
        }
      } else if (platform === 'youtube') {
        const vid = sp.get('v') || u.pathname.match(/\/shorts\/([0-9a-zA-Z_-]{11})/)?.[1] || '';
        if (/^[0-9a-zA-Z_-]{11}$/.test(vid)) return `https://www.youtube.com/watch?v=${vid}`;
      } else if (platform === 'kuaishou') {
        const pid = sp.get('photoId') || u.pathname.match(/\/(?:short-video|photo)\/([0-9a-zA-Z_-]+)/)?.[1] || '';
        if (pid) return `https://www.kuaishou.com/short-video/${pid}`;
      }
      return rawUrl;
    } catch {
      return rawUrl;
    }
  }

  public async captureActivePlatformView(): Promise<Buffer | null> {
    const view = this.platformViews.get(this.activePlatform);
    if (!view) return null;
    const img = await view.webContents.capturePage();
    return img.toPNG();
  }

  private async searchPlatformList(query: string, configs: PlatformConfig[]): Promise<BatchSearchResult> {
    const trimmed = (query || '').trim();
    if (!trimmed) {
      return {
        query: '',
        totalPlatforms: 0,
        submittedPlatforms: [],
        failedPlatforms: [],
      };
    }
    const cleanQuery = trimmed.slice(0, 200);
    const encoded = encodeURIComponent(cleanQuery);

    this.bootstrappingDeferred = false;
    const submitted: PlatformId[] = [];
    const failed: { platform: PlatformId; reason: string }[] = [];

    for (const config of configs) {
      const pid = config.id;
      const view = this.platformViews.get(pid);

      if (!view) {
        failed.push({ platform: pid, reason: '平台视图未初始化' });
        continue;
      }

      if (view.webContents.isDestroyed()) {
        failed.push({ platform: pid, reason: '平台视图已销毁' });
        continue;
      }

      if (!config.searchUrlTemplate || !config.searchUrlTemplate.includes('{query}')) {
        failed.push({ platform: pid, reason: '未配置有效搜索模板' });
        continue;
      }

      const searchUrl = config.searchUrlTemplate.replace('{query}', encoded);

      try {
        this.navErrors.delete(pid);
        this.loadedInitialUrl.add(pid);
        // Directly navigate the platform view's webContents without modifying activePlatform
        view.webContents.loadURL(searchUrl).catch((err: any) => {
          if (err?.code !== 'ERR_ABORTED' && err?.errno !== -3) {
            console.warn(`[PlatformManager] Search load error for ${pid}:`, err?.message);
          }
        });
        submitted.push(pid);
      } catch (err: any) {
        console.warn(`[PlatformManager] Failed to dispatch search for ${pid}:`, err?.message);
        failed.push({ platform: pid, reason: err?.message || '发起导航失败' });
      }
    }

    // Update nav state for active view
    const activeView = this.platformViews.getRaw(this.activePlatform);
    if (activeView && !activeView.webContents.isDestroyed()) {
      this.emitNavState();
    }

    return {
      query: cleanQuery,
      totalPlatforms: configs.length,
      submittedPlatforms: submitted,
      failedPlatforms: failed,
    };
  }

  // Unified cross-platform batch search
  public async searchAllPlatforms(query: string): Promise<BatchSearchResult> {
    const configs = Object.values(PLATFORM_CONFIGS).filter((c) =>
      this.enabledPlatformIds.includes(c.id)
    );
    return this.searchPlatformList(query, configs);
  }

  // Scoped fast search: searches only active platform (or visible split panes) to avoid multi-renderer & proxy congestion
  public async searchActivePlatforms(query: string): Promise<BatchSearchResult> {
    const targetIds: PlatformId[] =
      this.layoutMode === 'single'
        ? [this.activePlatform]
        : Array.from(new Set(this.getVisiblePanes().map((p) => p.platform)));
    const configs = targetIds
      .map((id) => PLATFORM_CONFIGS[id])
      .filter((c): c is PlatformConfig => Boolean(c) && this.enabledPlatformIds.includes(c.id));
    return this.searchPlatformList(query, configs);
  }

  private releaseSingleView(p: PlatformId, isCrash: boolean = false): boolean {
    const view = this.platformViews.getRaw(p);
    if (!view) return false;
    try {
      if (!isCrash && typeof view.webContents.getURL === 'function' && !view.webContents.isDestroyed?.()) {
        const curUrl = view.webContents.getURL();
        if (curUrl && (curUrl.startsWith('http://') || curUrl.startsWith('https://'))) {
          this.lastPlatformUrls.set(p, curUrl);
        }
      }
      if (this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.contentView.children.includes(view)) {
        this.mainWindow.contentView.removeChildView(view);
      }
      const wcAny = view.webContents as any;
      if (typeof wcAny?.close === 'function' && !wcAny.isDestroyed?.()) {
        wcAny.close();
      }
    } catch {
      // ignore cleanup error
    }
    this.platformViews.delete(p);
    this.loadedInitialUrl.delete(p);
    this.lastViewPlacement.delete(p);
    this.lastAdaptiveZoom.delete(p);
    this.navErrors.delete(p);
    this.viewLastHiddenAt.delete(p);
    return true;
  }

  private getProtectedPlatforms(): Set<PlatformId> {
    const keepIds = new Set<PlatformId>(
      this.layoutMode === 'single'
        ? [this.activePlatform]
        : this.getVisiblePanes().map((p) => p.platform)
    );
    if (this.fullscreenPlatform) {
      keepIds.add(this.fullscreenPlatform);
    }
    return keepIds;
  }

  // Reclaim RAM/CPU from hidden inactive platform renderers while preserving disk sessions/cookies & active panes
  public releaseBackgroundViews(): { releasedCount: number } {
    const keepIds = this.getProtectedPlatforms();
    let releasedCount = 0;
    for (const p of Array.from(this.platformViews.keys())) {
      if (keepIds.has(p)) continue;
      if (this.releaseSingleView(p)) {
        releasedCount++;
      }
    }
    return { releasedCount };
  }

  /**
   * Called when the window is hidden to the system tray: pauses playback and releases all
   * non-visible background platform renderers to free RAM while running in the background.
   */
  public suspendForTray(): { releasedCount: number } {
    this.pauseAllMediaPlayback();
    if (this.storageManager.getSettings().memorySaver === false) {
      return { releasedCount: 0 };
    }
    return this.releaseBackgroundViews();
  }

  public getMemoryUsageInfo(): {
    totalMB: number;
    processCount: number;
    details: Array<{ type: string; label: string; mb: number }>;
  } {
    const { app } = require('electron') as typeof import('electron');
    const metrics = typeof app.getAppMetrics === 'function' ? app.getAppMetrics() : [];
    const labelMap: Record<string, string> = {
      Browser: '主进程',
      GPU: 'GPU 图形加速',
      Tab: '平台网页渲染',
      Utility: '系统服务',
      AudioService: '音频服务',
    };
    const buckets = new Map<string, { type: string; label: string; mb: number }>();
    let totalMB = 0;
    for (const m of metrics) {
      const mb = Math.round((m.memory.workingSetSize || 0) / 1024);
      totalMB += mb;
      let key: string = m.type;
      let label = labelMap[m.type] || m.name || m.type;
      if (m.type === 'Utility') {
        if (m.name === 'Network Service') { key = 'Net'; label = '网络服务'; }
        else if (m.name === 'Audio Service') { key = 'Audio'; label = '音频服务'; }
      } else if (m.type === 'Tab') {
        const match = m.name && Object.entries(PLATFORM_CONFIGS).find(([id]) => (m.name || '').toLowerCase().includes(id));
        if (match) label = `网页渲染 (${match[1].name})`;
      }
      const cur = buckets.get(key);
      if (cur) cur.mb += mb;
      else buckets.set(key, { type: key, label, mb });
    }
    const details = Array.from(buckets.values()).sort((a, b) => b.mb - a.mb);
    return { totalMB, processCount: metrics.length, details };
  }

  /**
   * Automatically hibernates long-idle hidden background renderers (preserving their last URL)
   * while keeping up to `maxWarmHidden` most-recent hidden platform warm for fast back/forth switching.
   */
  public pruneIdleBackgroundViews(
    maxIdleMs: number = 45_000,
    maxWarmHidden: number = 1,
    overflowGraceMs: number = 15_000
  ): number {
    if (!this.platformViewVisible || this.viewMode !== 'platform') return 0;
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return 0;

    const keepIds = this.getProtectedPlatforms();
    const now = Date.now();
    const hiddenEntries: Array<{ platform: PlatformId; hiddenAt: number }> = [];
    for (const p of this.platformViews.keys()) {
      if (keepIds.has(p)) continue;
      hiddenEntries.push({ platform: p, hiddenAt: this.viewLastHiddenAt.get(p) ?? now });
    }
    hiddenEntries.sort((a, b) => b.hiddenAt - a.hiddenAt);

    let released = 0;
    for (let i = 0; i < hiddenEntries.length; i++) {
      const { platform, hiddenAt } = hiddenEntries[i];
      const threshold = i >= maxWarmHidden ? overflowGraceMs : maxIdleMs;
      if (now - hiddenAt >= threshold) {
        if (this.releaseSingleView(platform)) {
          released++;
        }
      }
    }
    return released;
  }

  private applyViewBackgroundColor(view: WebContentsView, theme?: ThemeId): void {
    if (typeof (view as any).setBackgroundColor !== 'function') return;
    const bg = (theme && THEME_BG_COLORS[theme]) || THEME_BG_COLORS.dark;
    try {
      (view as any).setBackgroundColor(bg);
    } catch {
      // ignore
    }
  }

  public syncThemeBackground(theme?: ThemeId): void {
    const resolvedTheme = theme || this.storageManager.getSettings().theme || 'dark';
    for (const view of this.platformViews.values()) {
      this.applyViewBackgroundColor(view, resolvedTheme);
    }
  }

  private invalidateView(view?: WebContentsView): void {
    if (!view || view.webContents.isDestroyed?.()) return;
    const wcAny = view.webContents as any;
    if (typeof wcAny.invalidate === 'function') {
      try {
        wcAny.invalidate();
      } catch {
        // ignore
      }
    }
  }

  public invalidateVisibleViews(): void {
    for (const p of this.getProtectedPlatforms()) {
      this.invalidateView(this.platformViews.getRaw(p));
    }
  }

  /**
   * Recovers visible WebContentsView compositor surfaces after a GPU process exit/reset.
   */
  public recoverFromGpuCrash(): void {
    if (!this.mainWindow || this.mainWindow.isDestroyed()) return;
    this.lastViewPlacement.clear();
    const keepIds = this.getProtectedPlatforms();
    for (const p of keepIds) {
      const view = this.platformViews.getRaw(p);
      if (!view) continue;
      if (view.webContents.isCrashed?.() || view.webContents.isDestroyed?.()) {
        this.releaseSingleView(p, true);
        this.ensureView(p, true);
      } else {
        this.invalidateView(view);
      }
    }
    this.updateViewPlacement();
    // Force full redraw of main UI + child views after GPU reset
    try { this.mainWindow.webContents.invalidate(); } catch {}
  }

  // Navigation commands for active platform / focused pane
  public openUrlInPlatform(platform: PlatformId, url: string, paneId?: string): void {
    if (!PLATFORM_CONFIGS[platform]) return;
    this.bootstrappingDeferred = false;
    if (this.viewMode !== 'platform') this.viewMode = 'platform';
    if (this.layoutMode === 'single') {
      this.activePlatform = platform;
      this.ensureView(platform, false);
      this.loadedInitialUrl.add(platform);
      const v = this.platformViews.getRaw(platform);
      if (v && !v.webContents.isDestroyed()) v.webContents.loadURL(url).catch(() => {});
      this.updateViewPlacement();
      this.emitNavState();
      return;
    }
    let targetPane: PaneInfo | undefined;
    if (paneId) {
      const norm = paneId === 'left' ? 'pane-1' : paneId === 'right' ? 'pane-2' : paneId;
      targetPane = this.panes.find((p) => p.id === norm);
    }
    if (!targetPane) targetPane = this.getVisiblePanes().find((p) => p.platform === platform);
    if (!targetPane) targetPane = this.panes.find((p) => p.id === this.focusedPaneId) || this.panes[0];
    if (targetPane.platform !== platform) {
      const dup = this.getVisiblePanes().find((p) => p.platform === platform && p.id !== targetPane!.id);
      if (dup) targetPane = dup;
      else targetPane.platform = platform;
    }
    this.focusedPaneId = targetPane.id;
    this.ensureView(platform, false);
    this.loadedInitialUrl.add(platform);
    this.platformViewVisible = true;
    this.updateViewPlacement();
    const v = this.platformViews.getRaw(platform);
    if (v && !v.webContents.isDestroyed()) v.webContents.loadURL(url).catch(() => {});
    this.emitNavState();
    this.emitSplitConfig();
  }


  public navigate(url: string): void {
    this.bootstrappingDeferred = false;
    const target = this.getEffectivePlatform();
    const view = this.ensureView(target, false);
    if (view) {
      this.loadedInitialUrl.add(target);
      view.webContents.loadURL(url);
    }
  }

  public goBack(): void {
    const target = this.getEffectivePlatform();
    const view = this.platformViews.getRaw(target);
    if (view && view.webContents.canGoBack()) {
      view.webContents.goBack();
    }
  }

  public goForward(): void {
    const target = this.getEffectivePlatform();
    const view = this.platformViews.getRaw(target);
    if (view && view.webContents.canGoForward()) {
      view.webContents.goForward();
    }
  }

  public reload(): void {
    const target = this.getEffectivePlatform();
    const view = this.platformViews.getRaw(target);
    if (view) {
      this.navErrors.delete(target);
      view.webContents.reload();
    }
  }

  public stopLoading(): void {
    const target = this.getEffectivePlatform();
    const view = this.platformViews.getRaw(target);
    if (view) {
      view.webContents.stop();
    }
  }

  public openExternal(url?: string): void {
    const targetUrl = url || this.getNavigationState().currentUrl;
    if (targetUrl) {
      this.safeOpenExternal(targetUrl);
    }
  }

  public destroy(): void {
    if (this.idleCleanupTimer) {
      clearInterval(this.idleCleanupTimer);
      this.idleCleanupTimer = null;
    }
    for (const view of this.platformViews.values()) {
      try {
        if (this.mainWindow && !this.mainWindow.isDestroyed()) {
          this.mainWindow.contentView.removeChildView(view);
        }
      } catch (e) {
        console.error('Error destroying view:', e);
      }
    }
    this.platformViews.clear();
  }
}
