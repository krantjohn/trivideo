import React, { useState, useEffect, useRef, useCallback, Suspense } from 'react';
import { Download, RefreshCw, X, ArrowUpCircle } from 'lucide-react';
import { Sidebar } from './components/Sidebar';
import { TopNav } from './components/TopNav';
import { triVideoService } from './services/api';

const SettingsModal = React.lazy(() =>
  import('./components/SettingsModal').then((m) => ({ default: m.SettingsModal }))
);
const OnboardingModal = React.lazy(() =>
  import('./components/OnboardingModal').then((m) => ({ default: m.OnboardingModal }))
);
const SplitView = React.lazy(() =>
  import('./components/SplitView').then((m) => ({ default: m.SplitView }))
);
const DownloadModal = React.lazy(() =>
  import('./components/DownloadModal').then((m) => ({ default: m.DownloadModal }))
);
const DownloadProgressBar = React.lazy(() =>
  import('./components/DownloadModal').then((m) => ({ default: m.DownloadProgressBar }))
);
const FavoritesView = React.lazy(() =>
  import('./components/FavoritesView').then((m) => ({ default: m.FavoritesView }))
);

const PLATFORM_CONFIGS_FALLBACK_HOME: Record<string, string> = {
  bilibili: 'https://www.bilibili.com/',
  douyin: 'https://www.douyin.com/',
  xiaohongshu: 'https://www.xiaohongshu.com/explore',
  youtube: 'https://www.youtube.com/',
  kuaishou: 'https://www.kuaishou.com/',
};

const ModalLoadingFallback = (
  <div
    style={{
      position: 'fixed',
      inset: 0,
      backgroundColor: 'rgba(0, 0, 0, 0.55)',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 110,
      color: 'var(--text-secondary)',
      fontSize: '13px',
    }}
  >
    正在加载界面...
  </div>
);
import {
  PlatformId,
  PlatformConfig,
  ViewMode,
  NavigationState,
  PlatformSessionStatus,
  AppSettings,
  LayoutMode,
  PaneId,
  SplitConfig,
  ContentBounds,
  ThemeId,
  UpdateInfo,
  SniffedMediaInfo,
  BinaryToolStatus,
  MediaDownloadTask,
  MediaDownloadType,
  MediaEngineType,
  BookmarkItem,
} from '../types';
import { resolveWallpaperUrl } from './assets/CatAssets';

const getInitialBootQuery = (): { theme: ThemeId; collapsed: boolean } => {
  try {
    const sp = new URLSearchParams(window.location.search);
    const t = sp.get('theme') as ThemeId | null;
    const collapsed = sp.get('collapsed') === '1';
    return {
      theme: t || 'dark',
      collapsed,
    };
  } catch {
    return { theme: 'dark', collapsed: false };
  }
};

export const App: React.FC = () => {
  const initialBootQuery = getInitialBootQuery();
  const [platforms, setPlatforms] = useState<PlatformConfig[]>([]);
  const [activePlatform, setActivePlatform] = useState<PlatformId>('bilibili');
  const [viewMode, setViewMode] = useState<ViewMode>('platform');
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialBootQuery.collapsed);
  const [theme, setTheme] = useState<ThemeId>(initialBootQuery.theme);
  const [settings, setSettings] = useState<AppSettings>({
    theme: initialBootQuery.theme,
    lastPlatform: 'bilibili',
    sidebarCollapsed: initialBootQuery.collapsed,
    hardwareAcceleration: true,
    clearCacheOnExit: false,
    userAgentType: 'chrome',
  });

  const [navState, setNavState] = useState<NavigationState>({
    canGoBack: false,
    canGoForward: false,
    isLoading: false,
    currentUrl: 'https://www.bilibili.com/',
    title: '哔哩哔哩',
  });

  const [sessionStatuses, setSessionStatuses] = useState<Record<PlatformId, PlatformSessionStatus>>({
    bilibili: { platform: 'bilibili', isLoggedIn: false, cookieCount: 0, lastChecked: Date.now() },
    douyin: { platform: 'douyin', isLoggedIn: false, cookieCount: 0, lastChecked: Date.now() },
    xiaohongshu: { platform: 'xiaohongshu', isLoggedIn: false, cookieCount: 0, lastChecked: Date.now() },
    youtube: { platform: 'youtube', isLoggedIn: false, cookieCount: 0, lastChecked: Date.now() },
    kuaishou: { platform: 'kuaishou', isLoggedIn: false, cookieCount: 0, lastChecked: Date.now() },
  });

  const [isMaximized, setIsMaximized] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [isSessionsTabOpen, setIsSessionsTabOpen] = useState(false);
  const [isWizardOpen, setIsWizardOpen] = useState(false);
  const [isDownloadModalOpen, setIsDownloadModalOpen] = useState(false);
  const [selectedDownloadPane, setSelectedDownloadPane] = useState<string>('pane-1');
  const [sniffedMedia, setSniffedMedia] = useState<SniffedMediaInfo | null>(null);
  const [isSniffingMedia, setIsSniffingMedia] = useState(false);
  const [binaryStatus, setBinaryStatus] = useState<BinaryToolStatus | null>(null);
  const [isInstallingBinaries, setIsInstallingBinaries] = useState(false);
  const [downloadTask, setDownloadTask] = useState<MediaDownloadTask | null>(null);
  const activeDownloadTaskIdRef = useRef<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [autoUpdateInfo, setAutoUpdateInfo] = useState<UpdateInfo | null>(null);
  const [isUpdatePromptOpen, setIsUpdatePromptOpen] = useState(false);
  const [isAutoDownloading, setIsAutoDownloading] = useState(false);
  const [autoDownloadProgress, setAutoDownloadProgress] = useState<{ percent: number; transferred: number; total: number } | null>(null);
  const [isBootstrapReady, setIsBootstrapReady] = useState(false);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const bookmarksRef = useRef<BookmarkItem[]>([]);
  useEffect(() => {
    bookmarksRef.current = bookmarks;
  }, [bookmarks]);
  useEffect(() => {
    triVideoService.getBookmarks().then((list) => {
      if (Array.isArray(list)) setBookmarks(list);
    }).catch(() => {});
  }, []);

  const [layoutMode, setLayoutMode] = useState<LayoutMode>('single');
  const [splitConfig, setSplitConfig] = useState<SplitConfig>({
    mode: 'single',
    leftPlatform: 'bilibili',
    rightPlatform: 'youtube',
    focusedPane: 'left',
    splitRatio: 0.5,
  });

  const viewportRef = useRef<HTMLDivElement>(null);
  const lastBoundsRef = useRef<{ x: number; y: number; width: number; height: number } | null>(null);
  const lastViewVisibleRef = useRef<boolean | null>(null);
  const bootstrapResolvedRef = useRef<boolean>(false);
  const customBgTouchedRef = useRef<boolean>(false);

  // Sync theme to root html element
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);

  // Sync custom background and frosted glass attributes to root html element
  useEffect(() => {
    const activeBgUrl = settings.customBgEnabled ? resolveWallpaperUrl(settings.customBgImage) : '';
    if (settings.customBgEnabled && activeBgUrl) {
      document.documentElement.setAttribute('data-custom-bg', 'true');
      document.documentElement.style.setProperty('--custom-bg-blur', `${settings.customBgBlur ?? 16}px`);
      document.documentElement.style.setProperty('--custom-bg-opacity', `${settings.customBgOpacity ?? 0.65}`);
    } else {
      document.documentElement.removeAttribute('data-custom-bg');
      document.documentElement.style.removeProperty('--custom-bg-blur');
      document.documentElement.style.removeProperty('--custom-bg-opacity');
    }
  }, [settings.customBgEnabled, settings.customBgImage, settings.customBgBlur, settings.customBgOpacity]);

  // Initial load via single-roundtrip bootstrap IPC
  useEffect(() => {
    async function init() {
      try {
        let loadedPlatforms: PlatformConfig[] = [];
        let loadedSettings: AppSettings | null = null;
        let max = false;
        let loadedSplit: SplitConfig | null = null;

        if (triVideoService.getBootstrapState) {
          const boot = await triVideoService.getBootstrapState();
          loadedPlatforms = boot.platforms || [];
          loadedSettings = boot.settings || null;
          max = Boolean(boot.isMaximized);
          loadedSplit = boot.splitConfig || null;
        } else {
          const [p, s, m, sp] = await Promise.all([
            triVideoService.getPlatforms(),
            triVideoService.getSettings(),
            triVideoService.isMaximized(),
            triVideoService.getSplitConfig(),
          ]);
          loadedPlatforms = p;
          loadedSettings = s;
          max = m;
          loadedSplit = sp;
        }

        bootstrapResolvedRef.current = true;
        setPlatforms(loadedPlatforms);
        if (loadedSettings) {
          setSettings(loadedSettings);
          if (loadedSettings.theme) {
            setTheme(loadedSettings.theme);
          }
          setSidebarCollapsed(Boolean(loadedSettings.sidebarCollapsed));
          if (loadedSettings.platformSetupCompleted === false) {
            setIsWizardOpen(true);
          }
          if (loadedSettings.lastPlatform) {
            setActivePlatform(loadedSettings.lastPlatform);
          }
        }
        setIsMaximized(max);
        if (loadedSplit) {
          setSplitConfig(loadedSplit);
          setLayoutMode(loadedSplit.mode);
        }
      } catch (err) {
        console.error('Initialization error:', err);
      } finally {
        bootstrapResolvedRef.current = true;
        setIsBootstrapReady(true);
      }
    }
    init();
  }, []);

  // Listeners for window events & navigation state
  useEffect(() => {
    const unsubTheme = triVideoService.onThemeChange((newTheme: ThemeId) => {
      setTheme(newTheme);
    });

    const unsubNav = triVideoService.onNavigationStateChange((state: NavigationState) => {
      setNavState(state);
    });

    const unsubMax = triVideoService.onMaximizeChange((max: boolean) => {
      setIsMaximized(max);
    });

    const unsubFs = triVideoService.onFullscreenChange((fs: boolean) => {
      setIsFullscreen(fs);
    });

    const unsubSplit = triVideoService.onSplitConfigChange((cfg) => {
      setSplitConfig(cfg);
      setLayoutMode(cfg.mode);
    });

    const unsubDownload = triVideoService.onMediaDownloadProgress((task) => {
      if (!task || !task.taskId) return;
      if (activeDownloadTaskIdRef.current && task.taskId !== activeDownloadTaskIdRef.current) {
        return; // Ignore progress from other/background tasks so the progress bar never jumps around
      }
      setDownloadTask(task);
    });

    return () => {
      unsubTheme();
      unsubNav();
      unsubMax();
      unsubFs();
      unsubSplit();
      unsubDownload();
    };
  }, []);

  // Hydrate full settings (such as omitted large customBgImage) immediately on Settings open
  // without waking unused Chromium partitions.
  useEffect(() => {
    if (!isSettingsOpen) return;
    let active = true;

    triVideoService
      .getSettings()
      .then((fullSettings) => {
        if (!active || !fullSettings) return;
        setSettings((prev) => {
          if (customBgTouchedRef.current || prev.customBgImage || !fullSettings.customBgImage) {
            return prev;
          }
          return { ...prev, customBgImage: fullSettings.customBgImage };
        });
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [isSettingsOpen]);

  // Load & poll session statuses ONLY while Settings "平台会话隔离" tab is open
  useEffect(() => {
    if (!isSettingsOpen || !isSessionsTabOpen) return;
    let active = true;

    const refreshSessions = async () => {
      try {
        const statuses = await triVideoService.getSessionStatus();
        if (active && statuses) {
          setSessionStatuses((prev) => ({ ...prev, ...statuses }));
        }
      } catch {
        // ignore
      }
    };

    refreshSessions();
    const interval = setInterval(refreshSessions, 15000);

    return () => {
      active = false;
      clearInterval(interval);
    };
  }, [isSettingsOpen, isSessionsTabOpen]);

  // Pre-warm lazy modal/split chunks shortly after initial render so opening them never flashes dark backdrop
  useEffect(() => {
    const timer = setTimeout(() => {
      import('./components/DownloadModal').catch(() => {});
      import('./components/SettingsModal').catch(() => {});
      import('./components/SplitView').catch(() => {});
    }, 2200);
    return () => clearTimeout(timer);
  }, []);

  // Manage WebContentsView visibility when settings modal, wizard, download panel, or update prompt toggles
  useEffect(() => {
    const visible = !isSettingsOpen && !isWizardOpen && !isUpdatePromptOpen || (isDownloadModalOpen && layoutMode === 'single' && viewMode === 'platform');
    if (!isBootstrapReady && visible) {
      return;
    }
    if (lastViewVisibleRef.current === visible) {
      return;
    }
    lastViewVisibleRef.current = visible;
    triVideoService.setPlatformViewVisible(visible);
  }, [isBootstrapReady, isSettingsOpen, isWizardOpen, isDownloadModalOpen, isUpdatePromptOpen, layoutMode, viewMode]);

  // Handle Escape key to dismiss update prompt or exit fullscreen
  useEffect(() => {
    if (!isFullscreen && !isUpdatePromptOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (isUpdatePromptOpen && !isAutoDownloading) {
        setIsUpdatePromptOpen(false);
      } else if (isFullscreen) {
        triVideoService.exitFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen, isUpdatePromptOpen, isAutoDownloading]);

  // Sync content bounds to WebContentsView whenever layout or viewport size changes
  const updateContentBounds = useCallback(() => {
    if (isFullscreen) return;
    if (!viewportRef.current) return;
    const rect = viewportRef.current.getBoundingClientRect();
    const next = {
      x: Math.round(rect.x),
      y: Math.round(rect.y),
      width: Math.round(rect.width),
      height: Math.round(rect.height),
    };
    // Ignore minimized / transient 0x0 viewport rects so active WebContentsView bounds never collapse
    if (next.width < 100 || next.height < 100) {
      return;
    }
    const prev = lastBoundsRef.current;
    if (
      prev &&
      prev.x === next.x &&
      prev.y === next.y &&
      prev.width === next.width &&
      prev.height === next.height
    ) {
      return;
    }
    lastBoundsRef.current = next;
    triVideoService.setContentBounds({
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
    });
  }, [isFullscreen]);

  useEffect(() => {
    updateContentBounds();
    const handleResize = () => updateContentBounds();
    const handleVisibility = () => {
      if (!document.hidden) {
        updateContentBounds();
      }
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('focus', handleResize);
    document.addEventListener('visibilitychange', handleVisibility);

    const ro = new ResizeObserver(() => {
      updateContentBounds();
    });
    if (viewportRef.current) {
      ro.observe(viewportRef.current);
    }

    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('focus', handleResize);
      document.removeEventListener('visibilitychange', handleVisibility);
      ro.disconnect();
    };
  }, [updateContentBounds, sidebarCollapsed, viewMode]);

  
  // Auto check for updates after active platform finishes initial load (avoid startup contention)
  useEffect(() => {
    const timer = setTimeout(async () => {
      try {
        const info = await triVideoService.checkForUpdates();
        if (info && info.hasUpdate) {
          setAutoUpdateInfo(info);
          setIsUpdatePromptOpen(true);
        }
      } catch (err) {
        console.warn('[AutoUpdateCheck] Error checking update:', err);
      }
    }, 8000);
    return () => clearTimeout(timer);
  }, []);

  const handleTriggerAutoUpdate = async () => {
    if (!autoUpdateInfo) return;
    setIsAutoDownloading(true);
    setAutoDownloadProgress({ percent: 0, transferred: 0, total: 0 });

    const unsubscribe = triVideoService.onUpdateProgress((progress) => {
      setAutoDownloadProgress(progress);
    });

    try {
      const res = await triVideoService.downloadAndInstallUpdate(autoUpdateInfo.downloadUrl || undefined);
      unsubscribe();
      if (!res.success) {
        setIsAutoDownloading(false);
        showToast(res.message);
      }
    } catch (err: any) {
      unsubscribe();
      setIsAutoDownloading(false);
      showToast(err?.message || '下载更新失败');
    }
  };

  const showToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 2500);
  };

  // Actions
  const handleToggleLayoutMode = async (mode: LayoutMode) => {
    if (mode === 'split' && visiblePlatforms.length < 2) {
      showToast('开启双屏至少需要启用两个平台，请在设置中启用更多平台');
      return;
    }
    if (mode === 'triple' && visiblePlatforms.length < 3) {
      showToast('开启三屏至少需要启用三个平台，请在设置中启用更多平台');
      return;
    }
    if (mode === 'quad' && visiblePlatforms.length < 4) {
      showToast('开启四屏至少需要启用四个平台，请在设置中启用更多平台');
      return;
    }
    setLayoutMode(mode);
    await triVideoService.setLayoutMode(mode);
    const cfg = await triVideoService.getSplitConfig();
    if (cfg) setSplitConfig(cfg);
    setTimeout(updateContentBounds, 50);
  };

  const handleSplitSelectPlatform = async (pane: PaneId, platform: PlatformId) => {
    const success = await triVideoService.setSplitPlatform(pane, platform);
    if (success) {
      const cfg = await triVideoService.getSplitConfig();
      if (cfg) setSplitConfig(cfg);
      setTimeout(updateContentBounds, 50);
    } else {
      showToast('该平台已在其他面板展示或不可用');
    }
  };

  const handleSetFocusPane = async (pane: PaneId) => {
    setSplitConfig((prev) => ({
      ...prev,
      focusedPane: pane,
      focusedPaneId: pane,
    }));
    await triVideoService.setFocusedPane(pane);
  };

  const handleSplitRatioChange = (ratio: number) => {
    setSplitConfig((prev) => ({ ...prev, splitRatio: ratio }));
  };

  const handleHorizontalRatioChange = (ratio: number) => {
    setSplitConfig((prev) => ({ ...prev, horizontalRatio: ratio }));
  };

  const handleSplitBoundsChange = useCallback(
    (bounds: { left: ContentBounds; right: ContentBounds }) => {
      if (isFullscreen) return;
      triVideoService.setSplitBounds(bounds);
    },
    [isFullscreen]
  );

  const handleMultiBoundsChange = useCallback(
    (bounds: Record<string, ContentBounds>) => {
      if (isFullscreen) return;
      triVideoService.setMultiPaneBounds(bounds);
    },
    [isFullscreen]
  );

  const handleReloadPane = () => {
    triVideoService.reload();
  };

  const handleGoHomePane = (pane: PaneId) => {
    const targetPane = splitConfig.panes?.find((p) => p.id === pane);
    let targetPlatform = targetPane?.platform;
    if (!targetPlatform) {
      targetPlatform = pane === 'left' ? splitConfig.leftPlatform : splitConfig.rightPlatform;
    }
    const cfg = platforms.find((p) => p.id === targetPlatform);
    if (cfg) {
      triVideoService.navigate(cfg.homeUrl);
    }
  };

  const handleSelectPlatform = async (p: PlatformId) => {
    if (layoutMode !== 'single') {
      const visible = splitConfig.panes || [
        { id: 'pane-1', platform: splitConfig.leftPlatform },
        { id: 'pane-2', platform: splitConfig.rightPlatform },
      ];
      const existing = visible.find((item) => item.platform === p);
      if (existing) {
        handleSetFocusPane(existing.id as PaneId);
        showToast(`已将焦点切换至「${platforms.find((item) => item.id === p)?.name}」`);
        return;
      }
      // Replace platform on currently focused pane
      const currentPaneId = splitConfig.focusedPaneId || splitConfig.focusedPane || 'pane-1';
      await handleSplitSelectPlatform(currentPaneId as PaneId, p);
      return;
    }

    setActivePlatform(p);
    setViewMode('platform');
    await triVideoService.switchPlatform(p);
    await triVideoService.setViewMode('platform');
    if (!isSettingsOpen && !isWizardOpen && !isDownloadModalOpen && !isUpdatePromptOpen) {
      lastViewVisibleRef.current = true;
      triVideoService.setPlatformViewVisible(true);
    }
    setTimeout(updateContentBounds, 50);
  };

  const handleSelectViewMode = async (mode: ViewMode) => {
    setViewMode(mode);
    await triVideoService.setViewMode(mode);
    setTimeout(updateContentBounds, 50);
  };

  // Bookmark current video/post (deduplicated by URL; toggle off if already bookmarked)
  const handleToggleBookmarkCurrent = useCallback(async (
    paneId?: string,
    override?: { platform?: PlatformId; title?: string; url?: string; coverUrl?: string; author?: string; duration?: string }
  ) => {
    try {
      if (viewMode !== 'platform') {
        setViewMode('platform');
        await triVideoService.setViewMode('platform');
      }
      const fallbackMeta = { title: navState.title, url: navState.currentUrl } as { title: string; url: string; coverUrl?: string; author?: string; duration?: string; platform?: PlatformId };
      const fetchedMeta = !override && triVideoService.getPageMetadata ? await triVideoService.getPageMetadata(paneId) : undefined;
      const meta = override || (fetchedMeta ? { ...fetchedMeta, platform: (fetchedMeta as any).platform as PlatformId | undefined } : fallbackMeta);
      const targetUrl = meta?.url || navState.currentUrl || '';
      if (!targetUrl) {
        showToast('未能获取当前页面地址');
        return;
      }
      const existing = bookmarksRef.current.find((b) => b.url === targetUrl);
      if (existing) {
        await triVideoService.removeBookmark(existing.id);
        setBookmarks((prev) => prev.filter((b) => b.id !== existing.id));
        showToast('已取消收藏');
        return;
      }
      const plat = meta?.platform || activePlatform;
      const newItem = await triVideoService.addBookmark({
        platform: plat as PlatformId,
        title: meta?.title || navState.title || '未命名作品',
        url: targetUrl,
        coverUrl: meta?.coverUrl,
        author: meta?.author,
        duration: meta?.duration,
      });
      setBookmarks((prev) => [newItem, ...prev.filter((b) => b.url !== newItem.url)]);
      showToast('已加入收藏夹，可在左侧「收藏夹」随时回看');
    } catch {
      showToast('收藏操作失败，请稍后重试');
    }
  }, [activePlatform, navState.currentUrl, navState.title, viewMode]);

  // Track whether current page URL is already bookmarked (also check canonical video match by bvid / modal_id / noteId)
  const isCurrentUrlBookmarked = (() => {
    if (!navState?.currentUrl || viewMode !== 'platform') return false;
    const cur = navState.currentUrl;
    return bookmarks.some((b) => {
      if (b.url === cur) return true;
      try {
        const u1 = new URL(cur), u2 = new URL(b.url);
        if (u1.origin !== u2.origin) return false;
        // Match /video/{id}, BV id, ?v=, /explore/{id}
        const idPat = /\/(video|explore)\/([A-Za-z0-9]+)/;
        const m1 = u1.pathname.match(idPat);
        const m2 = u2.pathname.match(idPat);
        if (m1 && m2 && m1[2] === m2[2]) return true;
        if (u1.searchParams.get('v') && u1.searchParams.get('v') === u2.searchParams.get('v')) return true;
        const mod1 = u1.searchParams.get('modal_id');
        const mod2 = u2.searchParams.get('modal_id');
        if (mod1 && (mod1 === mod2 || mod1 === u2.pathname.split('/').pop())) return true;
      } catch {}
      return false;
    });
  })();

  // Ctrl+D keyboard shortcut on shell UI (in-page Ctrl+D inside platform WebContents is separate)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'd' && !e.shiftKey && !e.altKey) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        if (!isSettingsOpen && !isWizardOpen) handleToggleBookmarkCurrent();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [handleToggleBookmarkCurrent, isSettingsOpen, isWizardOpen]);

  const handleOpenBookmark = async (item: BookmarkItem) => {
    const targetUrl = item.url || PLATFORM_CONFIGS_FALLBACK_HOME[item.platform] || '';
    if (!targetUrl) return;
    try {
      if (viewMode !== 'platform') {
        setViewMode('platform');
        await triVideoService.setViewMode('platform');
      }
      setActivePlatform(item.platform);
      if (triVideoService.openUrlInPlatform) {
        await triVideoService.openUrlInPlatform(item.platform, targetUrl);
      } else {
        await triVideoService.switchPlatform(item.platform);
        await triVideoService.navigate(targetUrl);
      }
      setTimeout(updateContentBounds, 80);
      showToast('正在打开收藏的作品...');
    } catch {
      showToast('打开收藏链接失败');
    }
  };

  const handleDeleteBookmark = async (id: string) => {
    await triVideoService.removeBookmark(id);
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  };

  const handleToggleTheme = () => {
    const themeCycle: ThemeId[] = ['adventure', 'dark', 'light', 'sakura'];
    const currentIndex = themeCycle.indexOf(theme);
    const nextTheme = currentIndex !== -1 ? themeCycle[(currentIndex + 1) % themeCycle.length] : 'dark';
    setTheme(nextTheme);
    triVideoService.updateSettings({ theme: nextTheme });
  };

  const handleToggleCollapse = () => {
    const next = !sidebarCollapsed;
    setSidebarCollapsed(next);
    triVideoService.updateSettings({ sidebarCollapsed: next });
    setTimeout(updateContentBounds, 100);
  };

  const handleSearch = async (query: string, syncAll: boolean = false) => {
    const trimmed = query.trim();
    if (!trimmed) return;

    if (viewMode !== 'platform') {
      setViewMode('platform');
      await triVideoService.setViewMode('platform');
    }

    try {
      const result = syncAll
        ? await triVideoService.searchAll(trimmed)
        : await (triVideoService.searchActive ? triVideoService.searchActive(trimmed) : triVideoService.searchAll(trimmed));
      if (result && result.submittedPlatforms.length > 0) {
        if (result.submittedPlatforms.length === 1) {
          const name = platforms.find((p) => p.id === result.submittedPlatforms[0])?.name || '当前平台';
          showToast(`已在「${name}」搜索：「${result.query}」`);
        } else if (result.failedPlatforms.length === 0) {
          showToast(`已向 ${result.submittedPlatforms.length} 个屏幕/平台提交搜索：「${result.query}」`);
        } else {
          showToast(`已提交 ${result.submittedPlatforms.length} 个平台搜索，${result.failedPlatforms.length} 个异常`);
        }
      } else {
        showToast('搜索提交未完成，请检查关键词或网络');
      }
    } catch (err) {
      console.error('Failed to execute search:', err);
      showToast('搜索提交失败，请重试');
    }
  };

  const enabledPlatformIds = settings.enabledPlatformIds && settings.enabledPlatformIds.length > 0
    ? settings.enabledPlatformIds
    : ['bilibili', 'douyin', 'xiaohongshu', 'youtube', 'kuaishou'];

  const visiblePlatforms = platforms.filter((p) => enabledPlatformIds.includes(p.id));

  const handleCompleteWizard = async (selectedPlatformIds: PlatformId[]) => {
    const nextLast = selectedPlatformIds.includes(activePlatform)
      ? activePlatform
      : selectedPlatformIds[0];
    const updated: Partial<AppSettings> = {
      platformSetupCompleted: true,
      enabledPlatformIds: selectedPlatformIds,
      lastPlatform: nextLast,
    };
    setSettings((prev) => ({ ...prev, ...updated }));
    setActivePlatform(nextLast);
    setIsWizardOpen(false);
    await triVideoService.updateSettings(updated);
    await triVideoService.switchPlatform(nextLast);
    setTimeout(updateContentBounds, 50);
    showToast(`设置完成！已启用 ${selectedPlatformIds.length} 个视频平台`);
  };

  const handleUpdateSettings = (updated: Partial<AppSettings>) => {
    if (updated.customBgImage !== undefined) {
      customBgTouchedRef.current = true;
    }
    setSettings((prev) => {
      const next = { ...prev, ...updated };
      if (updated.enabledPlatformIds && updated.enabledPlatformIds.length > 0) {
        if (!updated.enabledPlatformIds.includes(activePlatform)) {
          handleSelectPlatform(updated.enabledPlatformIds[0]);
        }
      }
      return next;
    });
    if (updated.theme) setTheme(updated.theme);
    triVideoService.updateSettings(updated);
  };

  const handleClearSession = async (platform: PlatformId) => {
    await triVideoService.clearPlatformSession(platform);
    const updated = await triVideoService.getSessionStatus(platform);
    setSessionStatuses((prev) => ({ ...prev, ...updated }));
  };

  const handleClearAllCache = async () => {
    try {
      await triVideoService.clearAllCache();
      showToast('网页临时缓存已清空');
    } catch {
      showToast('清理缓存遇到问题');
    }
  };

  // Single-item Media Sniffing & Watermark-Free Download Handlers
  const sniffRequestIdRef = useRef<number>(0);

  const handleSniffMedia = async (paneId?: string) => {
    const reqId = ++sniffRequestIdRef.current;
    setIsSniffingMedia(true);
    try {
      const [info, bin] = await Promise.all([
        triVideoService.sniffCurrentMedia(paneId),
        triVideoService.getBinaryStatus(),
      ]);
      if (reqId !== sniffRequestIdRef.current) return;
      setSniffedMedia(info);
      setBinaryStatus(bin);
      if (info?.paneId) {
        setSelectedDownloadPane(info.paneId);
      }
    } catch (err) {
      if (reqId !== sniffRequestIdRef.current) return;
      console.error('Sniff error:', err);
      showToast('嗅探当前窗口媒体失败，请重试');
    } finally {
      if (reqId === sniffRequestIdRef.current) {
        setIsSniffingMedia(false);
      }
    }
  };

  // Open right-side Download Drawer: video view stays mounted & VISIBLE the whole time, simply resized
  // narrower to leave 416px on the right. Closing restores full width — zero hiding, zero blur artifacts.
  const handleOpenDownloadModal = async () => {
    if (layoutMode === 'single' && viewMode === 'platform' && triVideoService.setDrawerReserveWidth) {
      try { await triVideoService.setDrawerReserveWidth(416); } catch {}
      // Ensure view is marked visible (without toggling false first)
      lastViewVisibleRef.current = true;
      try { await triVideoService.setPlatformViewVisible(true); } catch {}
    }
    setIsDownloadModalOpen(true);
    const resolvedPane =
      layoutMode === 'single'
        ? 'pane-1'
        : splitConfig.focusedPaneId ||
          (splitConfig.focusedPane === 'right' ? 'pane-2' : 'pane-1');
    setSelectedDownloadPane(resolvedPane);
    handleSniffMedia(resolvedPane);
  };

  const handleCloseDownloadModal = () => {
    setIsDownloadModalOpen(false);
    if (triVideoService.setDrawerReserveWidth) {
      triVideoService.setDrawerReserveWidth(0).catch(() => {});
    }
    setTimeout(updateContentBounds, 60);
  };

  const handleSelectDownloadPane = async (paneId: string) => {
    setSelectedDownloadPane(paneId);
    await handleSetFocusPane(paneId as PaneId);
    await handleSniffMedia(paneId);
  };

  const handleInstallBinaries = async () => {
    setIsInstallingBinaries(true);
    try {
      const res = await triVideoService.installBinaries();
      setBinaryStatus(res.status);
      showToast(res.message);
    } catch {
      showToast('配置本地 bin/ 组件遇到问题');
    } finally {
      setIsInstallingBinaries(false);
    }
  };

  const handleStartMediaDownload = async (
    type: MediaDownloadType,
    preferredEngine?: MediaEngineType
  ) => {
    try {
      const matchingSniff =
        sniffedMedia && (!sniffedMedia.paneId || sniffedMedia.paneId === selectedDownloadPane)
          ? sniffedMedia
          : undefined;
      const finalTask = await triVideoService.startMediaDownload({
        paneId: selectedDownloadPane,
        platform: matchingSniff?.platform,
        type,
        preferredEngine,
        sniffedInfo: matchingSniff,
      });
      activeDownloadTaskIdRef.current = finalTask.taskId;
      setDownloadTask(finalTask);
      if (finalTask.status === 'completed') {
        showToast(finalTask.statusText);
      } else if (finalTask.status === 'error') {
        showToast(finalTask.statusText);
      }
    } catch (err: any) {
      showToast(err?.message || '触发下载失败');
    }
  };

  const handleOpenDownloadFolder = async (targetPath?: string) => {
    await triVideoService.openDownloadFolder(targetPath);
  };

  const handleCancelMediaDownload = async (taskId: string) => {
    await triVideoService.cancelMediaDownload(taskId);
  };

  useEffect(() => {
    return () => {
      if (triVideoService.setDrawerReserveWidth) triVideoService.setDrawerReserveWidth(0).catch(() => {});
    };
  }, []);

  const isTaskRunning =
    downloadTask?.status === 'downloading' || downloadTask?.status === 'merging';

  const currentPlatformConfig = platforms.find((p) => p.id === activePlatform) || platforms[0];
  const activeBgUrl = settings.customBgEnabled ? resolveWallpaperUrl(settings.customBgImage) : '';

  const handleChromeClickCapture = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement | null;
    const btn = target?.closest('button');
    if (!btn) return;
    // Do not steal focus from buttons inside interactive modals
    if (btn.closest('[role="dialog"], .settings-modal-dialog, .onboarding-modal-dialog')) return;
    requestAnimationFrame(() => {
      btn.blur();
    });
  }, []);

  return (
    <div className="app-container" style={{ position: 'relative' }} onClickCapture={handleChromeClickCapture}>
      {/* Custom Background & Frosted Acrylic Layer */}
      {settings.customBgEnabled && activeBgUrl && (
        <div
          className="app-custom-bg-root"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundImage: `url("${activeBgUrl}")`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            zIndex: 0,
            pointerEvents: 'none',
          }}
        >
          {/* Tint overlay preserving text contrast while frosted chrome blurs over it */}
          <div
            style={{
              position: 'absolute',
              inset: 0,
              backgroundColor: 'var(--bg-primary)',
              opacity: settings.customBgOpacity ?? 0.65,
            }}
          />
        </div>
      )}

      {/* Sidebar */}
      <Sidebar
        collapsed={sidebarCollapsed}
        onToggleCollapse={handleToggleCollapse}
        platforms={visiblePlatforms}
        activePlatform={activePlatform}
        onSelectPlatform={handleSelectPlatform}
        viewMode={viewMode}
        onSelectViewMode={handleSelectViewMode}
        bookmarkCount={bookmarks.length}
        theme={theme}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setIsSettingsOpen(true)}
        sessionStatuses={sessionStatuses}
      />

      {/* Main Content Column */}
      <div className="main-column" style={{ position: 'relative', zIndex: 1 }}>
        {/* Top Platform and Navigation Bar */}
        <TopNav
          platforms={visiblePlatforms}
          activePlatform={activePlatform}
          onSelectPlatform={handleSelectPlatform}
          navState={navState}
          onGoBack={() => triVideoService.goBack()}
          onGoForward={() => triVideoService.goForward()}
          onReload={() => triVideoService.reload()}
          onStop={() => triVideoService.stopLoading()}
          onGoHome={() => currentPlatformConfig && triVideoService.navigate(currentPlatformConfig.homeUrl)}
          onOpenExternal={() => triVideoService.openExternal(navState.currentUrl)}
          onSearch={handleSearch}
          sessionStatuses={sessionStatuses}
          isMaximized={isMaximized}
          onMinimize={() => triVideoService.minimizeWindow()}
          onMaximize={() => triVideoService.maximizeWindow()}
          onClose={() => triVideoService.closeWindow()}
          layoutMode={layoutMode}
          onToggleLayoutMode={handleToggleLayoutMode}
          theme={theme}
          onOpenDownloadModal={handleOpenDownloadModal}
          isDownloading={isTaskRunning}
          onToggleBookmarkCurrent={() => handleToggleBookmarkCurrent()}
          isCurrentBookmarked={isCurrentUrlBookmarked}
          viewIsPlatformMode={viewMode === 'platform'}
        />

        {/* Toast Notification */}
        {toastMessage && (
          <div
            style={{
              position: 'absolute',
              top: '110px',
              left: '50%',
              transform: 'translateX(-50%)',
              backgroundColor: 'var(--bg-elevated)',
              color: 'var(--text-primary)',
              padding: '8px 16px',
              borderRadius: 'var(--radius-full)',
              fontSize: '12px',
              fontWeight: 500,
              boxShadow: 'var(--shadow-lg)',
              border: '1px solid var(--border-normal)',
              zIndex: 90,
              pointerEvents: 'none',
              animation: 'fadeIn 0.2s ease-out',
            }}
          >
            {toastMessage}
          </div>
        )}

        {/* Content Viewport */}
        <div ref={viewportRef} className="content-viewport">
          {viewMode === 'platform' && layoutMode !== 'single' && (
            <Suspense fallback={null}>
              <SplitView
                layoutMode={layoutMode}
                splitConfig={splitConfig}
                leftPlatform={splitConfig.leftPlatform}
                rightPlatform={splitConfig.rightPlatform}
                focusedPane={splitConfig.focusedPane}
                splitRatio={splitConfig.splitRatio}
                horizontalRatio={splitConfig.horizontalRatio}
                platforms={visiblePlatforms}
                onSetFocus={handleSetFocusPane}
                onSelectPlatform={handleSplitSelectPlatform}
                onRatioChange={handleSplitRatioChange}
                onVerticalRatioChange={handleSplitRatioChange}
                onHorizontalRatioChange={handleHorizontalRatioChange}
                onBoundsChange={handleSplitBoundsChange}
                onMultiBoundsChange={handleMultiBoundsChange}
                onReloadPane={handleReloadPane}
                onGoHomePane={handleGoHomePane}
              />
            </Suspense>
          )}
          {viewMode === 'favorites' && (
            <Suspense fallback={null}>
              <FavoritesView
                bookmarks={bookmarks}
                platforms={platforms}
                onOpenBookmark={handleOpenBookmark}
                onDeleteBookmark={handleDeleteBookmark}
                onAddCurrent={() => handleToggleBookmarkCurrent()}
              />
            </Suspense>
          )}
        </div>

        {/* Non-blocking Bottom Download Progress Bar (never covered by WebContentsView!) */}
        {downloadTask && !isDownloadModalOpen && (
          <Suspense fallback={null}>
            <DownloadProgressBar
              task={downloadTask}
              onOpenFolder={() => handleOpenDownloadFolder(downloadTask.outputPath)}
              onCancel={() => handleCancelMediaDownload(downloadTask.taskId)}
              onDismiss={() => { activeDownloadTaskIdRef.current = null; setDownloadTask(null); }}
              compact
            />
          </Suspense>
        )}
      </div>

      {/* Single-Item Media Sniff & Download Options Modal */}
      {isDownloadModalOpen && (
        <Suspense fallback={ModalLoadingFallback}>
          <DownloadModal
            isOpen={isDownloadModalOpen}
            onClose={handleCloseDownloadModal}
            drawerMode={layoutMode === 'single' && viewMode === 'platform'}
            layoutMode={layoutMode}
            splitConfig={splitConfig}
            platforms={visiblePlatforms}
            selectedPaneId={selectedDownloadPane}
            onSelectPane={handleSelectDownloadPane}
            sniffedInfo={sniffedMedia}
            isSniffing={isSniffingMedia}
            onRefreshSniff={handleSniffMedia}
            binaryStatus={binaryStatus}
            onInstallBinaries={handleInstallBinaries}
            isInstallingBinaries={isInstallingBinaries}
            activeTask={downloadTask}
            onStartDownload={handleStartMediaDownload}
            onOpenFolder={handleOpenDownloadFolder}
            onCancelTask={handleCancelMediaDownload}
            onBookmarkCurrent={sniffedMedia ? () => handleToggleBookmarkCurrent(selectedDownloadPane, {
              platform: sniffedMedia.platform,
              title: sniffedMedia.title,
              url: sniffedMedia.pageUrl,
              coverUrl: sniffedMedia.coverUrl,
              author: sniffedMedia.author,
              duration: sniffedMedia.duration,
            }) : undefined}
          />
        </Suspense>
      )}

      {/* Settings Modal */}
      {isSettingsOpen && (
        <Suspense fallback={ModalLoadingFallback}>
          <SettingsModal
            isOpen={isSettingsOpen}
            onClose={() => setIsSettingsOpen(false)}
            settings={settings}
            onUpdateSettings={handleUpdateSettings}
            sessionStatuses={sessionStatuses}
            onClearSession={handleClearSession}
            onClearAllCache={handleClearAllCache}
            onSessionsTabActive={setIsSessionsTabOpen}
          />
        </Suspense>
      )}


      {/* Auto Update Prompt Dialog */}
      {isUpdatePromptOpen && autoUpdateInfo && (
        <div
          style={{
            position: 'fixed',
            top: 0,
            left: 0,
            right: 0,
            bottom: 0,
            backgroundColor: 'rgba(0, 0, 0, 0.65)',
            backdropFilter: 'blur(8px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            animation: 'fadeIn 0.2s ease-out',
          }}
          onClick={() => !isAutoDownloading && setIsUpdatePromptOpen(false)}
        >
          <div
            className="settings-modal-dialog"
            style={{
              width: '520px',
              backgroundColor: 'var(--bg-card)',
              borderRadius: 'var(--radius-xl)',
              border: '1.5px solid var(--border-normal)',
              boxShadow: 'var(--shadow-lg)',
              padding: '24px',
              display: 'flex',
              flexDirection: 'column',
              gap: '16px',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {/* Header */}
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div
                  style={{
                    width: '42px',
                    height: '42px',
                    borderRadius: '12px',
                    backgroundColor: 'rgba(59, 130, 246, 0.15)',
                    border: '1px solid rgba(59, 130, 246, 0.3)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--accent-primary)',
                  }}
                >
                  <ArrowUpCircle size={24} />
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <h3 style={{ fontSize: '17px', fontWeight: 700, color: 'var(--text-primary)' }}>
                      同画新版本发布
                    </h3>
                    <span
                      style={{
                        fontSize: '11px',
                        padding: '2px 8px',
                        borderRadius: '12px',
                        backgroundColor: 'var(--accent-primary)',
                        color: '#FFF',
                        fontWeight: 600,
                      }}
                    >
                      v{autoUpdateInfo.latestVersion}
                    </span>
                  </div>
                  <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
                    当前安装版本: v{autoUpdateInfo.currentVersion} · 检测到官方最新更新
                  </div>
                </div>
              </div>

              {!isAutoDownloading && (
                <button
                  onClick={() => setIsUpdatePromptOpen(false)}
                  style={{
                    padding: '6px',
                    borderRadius: 'var(--radius-sm)',
                    color: 'var(--text-muted)',
                    cursor: 'pointer',
                  }}
                  className="hover-btn"
                >
                  <X size={18} />
                </button>
              )}
            </div>

            {/* Release notes */}
            <div
              style={{
                backgroundColor: 'var(--bg-input)',
                borderRadius: 'var(--radius-md)',
                padding: '12px 14px',
                border: '1px solid var(--border-subtle)',
                maxHeight: '160px',
                overflowY: 'auto',
                fontSize: '12px',
                color: 'var(--text-secondary)',
                lineHeight: '1.6',
                whiteSpace: 'pre-wrap',
              }}
            >
              {autoUpdateInfo.releaseNotes}
            </div>

            {/* Download progress if downloading */}
            {isAutoDownloading && autoDownloadProgress && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', color: 'var(--text-secondary)' }}>
                  <span>正在极速下载无损覆盖安装包...</span>
                  <span style={{ fontWeight: 600, color: 'var(--accent-primary)' }}>
                    {autoDownloadProgress.percent}% ({((autoDownloadProgress.transferred || 0) / (1024 * 1024)).toFixed(1)}MB / {((autoDownloadProgress.total || 0) / (1024 * 1024)).toFixed(1)}MB)
                  </span>
                </div>
                <div
                  style={{
                    width: '100%',
                    height: '8px',
                    borderRadius: '4px',
                    backgroundColor: 'var(--bg-input)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      height: '100%',
                      width: `${autoDownloadProgress.percent}%`,
                      backgroundColor: 'var(--accent-primary)',
                      borderRadius: '4px',
                      transition: 'width 0.2s linear',
                    }}
                  />
                </div>
              </div>
            )}

            {/* Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '6px' }}>
              {!isAutoDownloading && (
                <button
                  onClick={() => setIsUpdatePromptOpen(false)}
                  style={{
                    padding: '8px 16px',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--border-normal)',
                    color: 'var(--text-secondary)',
                    fontSize: '13px',
                    cursor: 'pointer',
                  }}
                  className="hover-btn"
                >
                  稍后提醒
                </button>
              )}
              <button
                disabled={isAutoDownloading}
                onClick={handleTriggerAutoUpdate}
                style={{
                  padding: '8px 20px',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--accent-primary)',
                  color: '#FFF',
                  fontWeight: 600,
                  fontSize: '13px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: isAutoDownloading ? 'not-allowed' : 'pointer',
                  boxShadow: 'var(--shadow-sm)',
                }}
                className={theme === 'adventure' ? 'rpg-bevel-btn rpg-btn-green' : 'hover-btn'}
              >
                {isAutoDownloading ? (
                  <>
                    <RefreshCw size={15} className="spin-animation" />
                    <span>极速更新中 ({autoDownloadProgress?.percent || 0}%)...</span>
                  </>
                ) : (
                  <>
                    <Download size={15} />
                    <span>立即极速升级</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* First-launch Setup Wizard */}
      {isWizardOpen && (
        <Suspense fallback={ModalLoadingFallback}>
          <OnboardingModal
            isOpen={isWizardOpen}
            platforms={platforms}
            onComplete={handleCompleteWizard}
          />
        </Suspense>
      )}
    </div>
  );
};

