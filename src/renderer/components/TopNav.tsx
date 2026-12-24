import React, { useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  RotateCw,
  X,
  Search,
  Minus,
  Square,
  Copy,
  Loader2,
  AlertCircle,
  Columns2,
  Columns3,
  LayoutGrid,
  Download,
  Star,
} from 'lucide-react';
import {
  PlatformId,
  PlatformConfig,
  NavigationState,
  PlatformSessionStatus,
  LayoutMode,
  ThemeId,
} from '../../types';
import { CatPawIcon } from '../assets/CatAssets';
import { WaxSealIcon, MilestoneNode } from '../assets/AdventureAssets';

interface TopNavProps {
  platforms: PlatformConfig[];
  activePlatform: PlatformId;
  onSelectPlatform: (platform: PlatformId) => void;
  navState: NavigationState;
  onGoBack: () => void;
  onGoForward: () => void;
  onReload: () => void;
  onStop: () => void;
  onGoHome: () => void;
  onOpenExternal: () => void;
  onSearch: (query: string, syncAll?: boolean) => void;
  sessionStatuses?: Record<PlatformId, PlatformSessionStatus>;
  isMaximized: boolean;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
  layoutMode?: LayoutMode;
  onToggleLayoutMode?: (mode: LayoutMode) => void;
  theme?: ThemeId;
  onOpenDownloadModal?: () => void;
  isDownloading?: boolean;
  onToggleBookmarkCurrent?: () => void;
  isCurrentBookmarked?: boolean;
  viewIsPlatformMode?: boolean;
}

export const TopNav: React.FC<TopNavProps> = ({
  platforms,
  activePlatform,
  onSelectPlatform,
  navState,
  onGoBack,
  onGoForward,
  onReload,
  onStop,
  onGoHome: _onGoHome,
  onOpenExternal: _onOpenExternal,
  onSearch,
  isMaximized,
  onMinimize,
  onMaximize,
  onClose,
  layoutMode = 'single',
  onToggleLayoutMode,
  theme,
  onOpenDownloadModal,
  isDownloading = false,
  onToggleBookmarkCurrent,
  isCurrentBookmarked = false,
  viewIsPlatformMode = true,
}) => {
  const [searchQuery, setSearchQuery] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [syncAllSearch, setSyncAllSearch] = useState(false);

  const handleTriggerSearch = async () => {
    const trimmed = searchQuery.trim();
    if (!trimmed || isSubmitting) return;

    try {
      setIsSubmitting(true);
      await onSearch(trimmed, syncAllSearch);
    } finally {
      setTimeout(() => setIsSubmitting(false), 300);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleTriggerSearch();
    }
  };

  const handleClearSearch = () => {
    setSearchQuery('');
  };

  return (
    <header
      className="drag-region"
      style={{
        height: '56px',
        backgroundColor: 'var(--bg-secondary)',
        borderBottom: '1px solid var(--border-subtle)',
        display: 'flex',
        alignItems: 'center',
        padding: '0 12px',
        gap: '12px',
        position: 'relative',
        zIndex: 10,
      }}
    >
      {/* 1. Platform Switch Tabs */}
      <div className="no-drag" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
        {platforms.map((p) => {
          const isActive = activePlatform === p.id;
          return (
            <button
              key={p.id}
              onClick={() => onSelectPlatform(p.id)}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
                padding: '6px 14px',
                borderRadius: 'var(--radius-full)',
                backgroundColor: isActive ? 'var(--bg-surface)' : 'transparent',
                color: isActive ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: isActive ? 600 : 500,
                fontSize: '13px',
                border: isActive ? `1.5px solid ${p.brandColor}` : '1.5px solid transparent',
                boxShadow: isActive ? `0 0 10px ${p.accentColor}33` : 'none',
                position: 'relative',
              }}
              className="platform-tab-btn"
            >
              {isActive && theme === 'cat' && (
                <CatPawIcon size={14} color={p.brandColor} />
              )}
              <span>{p.name}</span>
            </button>
          );
        })}
      </div>

      {/* 2. Navigation Controls */}
      <div
        className="no-drag"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '2px',
          marginLeft: '4px',
          padding: '2px',
          backgroundColor: 'var(--bg-surface)',
          borderRadius: 'var(--radius-md)',
          border: '1px solid var(--border-subtle)',
        }}
      >
        <button
          onClick={onGoBack}
          disabled={!navState.canGoBack}
          title="后退"
          style={{
            padding: '6px',
            borderRadius: 'var(--radius-sm)',
            color: navState.canGoBack ? 'var(--text-primary)' : 'var(--text-disabled)',
            cursor: navState.canGoBack ? 'pointer' : 'not-allowed',
          }}
          className="hover-btn"
        >
          <ArrowLeft size={15} />
        </button>

        <button
          onClick={onGoForward}
          disabled={!navState.canGoForward}
          title="前进"
          style={{
            padding: '6px',
            borderRadius: 'var(--radius-sm)',
            color: navState.canGoForward ? 'var(--text-primary)' : 'var(--text-disabled)',
            cursor: navState.canGoForward ? 'pointer' : 'not-allowed',
          }}
          className="hover-btn"
        >
          <ArrowRight size={15} />
        </button>

        <button
          onClick={navState.isLoading ? onStop : onReload}
          title={navState.isLoading ? '停止加载' : '刷新页面'}
          style={{
            padding: '6px',
            borderRadius: 'var(--radius-sm)',
            color: 'var(--text-secondary)',
          }}
          className="hover-btn"
        >
          {navState.isLoading ? <X size={15} /> : <RotateCw size={15} />}
        </button>

        
      </div>

      

      {/* 4. Error Indicator & Flexible Center Spacer */}
      {navState.hasError && (
        <div className="no-drag" style={{ display: 'flex', alignItems: 'center', marginLeft: '6px' }}>
          <button
            onClick={onReload}
            title={`页面加载失败: ${navState.errorDescription || '网络错误'}，点击重新加载`}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '4px 10px',
              borderRadius: 'var(--radius-full)',
              backgroundColor: 'rgba(239, 68, 68, 0.15)',
              color: 'var(--status-danger)',
              border: '1px solid rgba(239, 68, 68, 0.3)',
              fontSize: '11px',
              fontWeight: 500,
            }}
            className="hover-btn"
          >
            <AlertCircle size={13} />
            <span>加载遇到问题 · 点击重试</span>
          </button>
        </div>
      )}

      <div style={{ flex: 1 }} />

      {/* 5. Platform Search Box with Loading & Clear */}
      <div
        className="no-drag search-input-container"
        style={{
          display: 'flex',
          alignItems: 'center',
          backgroundColor: 'var(--bg-input)',
          border: navState.hasError ? '1px solid var(--status-danger)' : '1px solid var(--border-normal)',
          borderRadius: 'var(--radius-full)',
          padding: '4px 12px',
          width: '260px',
          gap: '8px',
          transition: 'all var(--transition-fast)',
        }}
      >
        <button
          data-id="btn-search-trigger"
          onClick={handleTriggerSearch}
          disabled={isSubmitting || !searchQuery.trim()}
          title="搜索"
          style={{
            color: searchQuery.trim() ? 'var(--accent-primary)' : 'var(--text-muted)',
            display: 'flex',
            alignItems: 'center',
            cursor: searchQuery.trim() ? 'pointer' : 'default',
            padding: 0,
          }}
          className="hover-btn"
        >
          {navState.isLoading ? (
            <Loader2 size={14} className="spin-animation" color="var(--accent-primary)" />
          ) : theme === 'adventure' ? (
            <WaxSealIcon size={18} />
          ) : (
            <Search size={14} />
          )}
        </button>
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={theme === 'cat' ? "全网聚合搜喵... 🐾 (Enter)" : theme === 'adventure' ? "探险全网视频卷轴... 📜 (Enter)" : "搜索 (Enter)..."}
          style={{
            flex: 1,
            minWidth: 0,
            background: 'transparent',
            fontSize: '12px',
            color: 'var(--text-primary)',
          }}
        />
        <button
          type="button"
          data-id="btn-search-scope"
          onClick={() => setSyncAllSearch((v) => !v)}
          title={syncAllSearch ? '当前为多端同时搜（点击切换为仅当前屏极速搜）' : '当前仅搜索所在屏幕，流畅不卡顿（点击切换多端同时搜）'}
          style={{
            fontSize: '10px',
            fontWeight: 600,
            padding: '2px 6px',
            borderRadius: 'var(--radius-full)',
            backgroundColor: syncAllSearch ? 'var(--accent-primary)' : 'var(--bg-surface)',
            color: syncAllSearch ? '#ffffff' : 'var(--text-muted)',
            border: '1px solid var(--border-subtle)',
            flexShrink: 0,
          }}
          className="hover-btn"
        >
          {syncAllSearch ? '多端' : '当前'}
        </button>
        {searchQuery && (
          <button
            onClick={handleClearSearch}
            title="清除内容"
            style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center' }}
          >
            <X size={13} />
          </button>
        )}
      </div>

      {/* 5A. One-click Bookmark Current Video/Post */}
      {onToggleBookmarkCurrent && viewIsPlatformMode && (
        <button
          type="button"
          data-id="btn-bookmark-current"
          onClick={onToggleBookmarkCurrent}
          title={isCurrentBookmarked ? '已收藏当前作品（点击取消收藏）' : '收藏当前正在看的视频/作品 (Ctrl+D)'}
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '4px',
            padding: '6px 10px',
            borderRadius: 'var(--radius-full)',
            backgroundColor: isCurrentBookmarked ? 'rgba(245, 158, 11, 0.18)' : 'var(--bg-surface)',
            border: isCurrentBookmarked ? '1px solid #f59e0b' : '1px solid var(--border-normal)',
            color: isCurrentBookmarked ? '#f59e0b' : 'var(--text-primary)',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
            flexShrink: 0,
          }}
          className="no-drag hover-btn"
        >
          <Star size={14} color={isCurrentBookmarked ? '#f59e0b' : '#f59e0b'} fill={isCurrentBookmarked ? '#f59e0b' : 'transparent'} />
          <span style={{ fontSize: '11px' }}>{isCurrentBookmarked ? '已收藏' : '收藏'}</span>
        </button>
      )}

      {/* 5B. Single-Item Media Sniff & Watermark-Free Download Trigger */}
      {onOpenDownloadModal && (
        <button
          type="button"
          data-id="btn-media-download"
          onClick={onOpenDownloadModal}
          title="单次媒体嗅探与无水印下载 (视频 / 音频 / 高清图文)"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '5px',
            padding: '6px 11px',
            borderRadius: 'var(--radius-full)',
            backgroundColor: isDownloading ? 'rgba(0, 174, 236, 0.18)' : 'var(--bg-surface)',
            border: isDownloading ? '1px solid var(--accent-primary)' : '1px solid var(--border-normal)',
            color: isDownloading ? 'var(--accent-primary)' : 'var(--text-primary)',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
            flexShrink: 0,
          }}
          className="no-drag hover-btn"
        >
          {isDownloading ? (
            <Loader2 size={14} className="spin-animation" color="var(--accent-primary)" />
          ) : (
            <Download size={14} color="var(--accent-primary)" />
          )}
          <span>嗅探下载</span>
        </button>
      )}

      {/* Layout Mode Toggle (Single, Split, Triple, Quad) */}
      {onToggleLayoutMode && (
        theme === 'adventure' ? (
          <div
            className="no-drag"
            style={{
              display: 'flex',
              alignItems: 'center',
              background: 'linear-gradient(180deg, #FBF4E4 0%, #EADBBA 100%)',
              borderRadius: '16px',
              padding: '3px 8px',
              border: '1.5px solid #C4AD82',
              boxShadow: 'inset 0 1px 3px rgba(60,30,10,0.2), 0 2px 5px rgba(0,0,0,0.3)',
              marginLeft: '6px',
              marginRight: '6px',
              gap: '6px',
            }}
          >
            <MilestoneNode label="单屏沉浸" roman="I" active={layoutMode === 'single'} onClick={() => onToggleLayoutMode('single')} />
            <div style={{ width: '6px', height: '1px', borderBottom: '1.5px dashed #8C684D' }} />
            <MilestoneNode label="左右双屏" roman="II" active={layoutMode === 'split'} onClick={() => onToggleLayoutMode('split')} />
            <div style={{ width: '6px', height: '1px', borderBottom: '1.5px dashed #8C684D' }} />
            <MilestoneNode label="三屏工作台" roman="III" active={layoutMode === 'triple'} onClick={() => onToggleLayoutMode('triple')} />
            <div style={{ width: '6px', height: '1px', borderBottom: '1.5px dashed #8C684D' }} />
            <MilestoneNode label="四屏矩阵" roman="IV" active={layoutMode === 'quad'} onClick={() => onToggleLayoutMode('quad')} />
          </div>
        ) : (
        <div
          className="no-drag"
          style={{
            display: 'flex',
            alignItems: 'center',
            backgroundColor: 'var(--bg-surface)',
            borderRadius: 'var(--radius-md)',
            padding: '2px',
            border: '1px solid var(--border-subtle)',
            marginLeft: '6px',
            marginRight: '6px',
            gap: '2px',
          }}
        >
          <button
            type="button"
            onClick={() => onToggleLayoutMode('single')}
            title="单平台全景模式"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '3px',
              padding: '4px 7px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: layoutMode === 'single' ? 'var(--bg-surface-active)' : 'transparent',
              color: layoutMode === 'single' ? 'var(--accent-primary)' : 'var(--text-muted)',
              fontWeight: layoutMode === 'single' ? 600 : 500,
              fontSize: '11px',
              border: layoutMode === 'single' ? '1px solid var(--accent-primary)' : '1px solid transparent',
              cursor: 'pointer',
            }}
          >
            <Square size={12} />
            <span>单屏</span>
          </button>

          <button
            type="button"
            disabled={platforms.length < 2}
            onClick={() => onToggleLayoutMode('split')}
            title={platforms.length < 2 ? '开启双屏需要至少启用 2 个平台' : '双平台左右分屏模式'}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '3px',
              padding: '4px 7px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: layoutMode === 'split' ? 'var(--bg-surface-active)' : 'transparent',
              color: layoutMode === 'split' ? 'var(--accent-primary)' : 'var(--text-muted)',
              fontWeight: layoutMode === 'split' ? 600 : 500,
              fontSize: '11px',
              border: layoutMode === 'split' ? '1px solid var(--accent-primary)' : '1px solid transparent',
              cursor: platforms.length < 2 ? 'not-allowed' : 'pointer',
              opacity: platforms.length < 2 ? 0.4 : 1,
            }}
          >
            <Columns2 size={12} />
            <span>双屏</span>
          </button>

          <button
            type="button"
            disabled={platforms.length < 3}
            onClick={() => onToggleLayoutMode('triple')}
            title={platforms.length < 3 ? '开启三屏需要至少启用 3 个平台' : '三平台工作台 (主视窗 + 侧边双窗)'}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '3px',
              padding: '4px 7px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: layoutMode === 'triple' ? 'var(--bg-surface-active)' : 'transparent',
              color: layoutMode === 'triple' ? 'var(--accent-primary)' : 'var(--text-muted)',
              fontWeight: layoutMode === 'triple' ? 600 : 500,
              fontSize: '11px',
              border: layoutMode === 'triple' ? '1px solid var(--accent-primary)' : '1px solid transparent',
              cursor: platforms.length < 3 ? 'not-allowed' : 'pointer',
              opacity: platforms.length < 3 ? 0.4 : 1,
            }}
          >
            <Columns3 size={12} />
            <span>三屏</span>
          </button>

          <button
            type="button"
            disabled={platforms.length < 4}
            onClick={() => onToggleLayoutMode('quad')}
            title={platforms.length < 4 ? '开启四屏需要至少启用 4 个平台' : '四平台聚合工作台 (四宫格矩阵)'}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '3px',
              padding: '4px 7px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: layoutMode === 'quad' ? 'var(--bg-surface-active)' : 'transparent',
              color: layoutMode === 'quad' ? 'var(--accent-primary)' : 'var(--text-muted)',
              fontWeight: layoutMode === 'quad' ? 600 : 500,
              fontSize: '11px',
              border: layoutMode === 'quad' ? '1px solid var(--accent-primary)' : '1px solid transparent',
              cursor: platforms.length < 4 ? 'not-allowed' : 'pointer',
              opacity: platforms.length < 4 ? 0.4 : 1,
            }}
          >
            <LayoutGrid size={12} />
            <span>四屏</span>
          </button>
        </div>
        )
      )}
      {/* 6. Window Controls (Minimize, Maximize, Close) */}
      <div
        className="no-drag"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: '2px',
          marginLeft: '4px',
        }}
      >
        <button
          onClick={onMinimize}
          title="最小化"
          style={{
            width: '32px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
            borderRadius: 'var(--radius-sm)',
          }}
          className="win-btn"
        >
          <Minus size={14} />
        </button>

        <button
          onClick={onMaximize}
          title={isMaximized ? '还原' : '最大化'}
          style={{
            width: '32px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
            borderRadius: 'var(--radius-sm)',
          }}
          className="win-btn"
        >
          {isMaximized ? <Copy size={12} /> : <Square size={12} />}
        </button>

        <button
          onClick={onClose}
          title="关闭"
          style={{
            width: '32px',
            height: '32px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            color: 'var(--text-secondary)',
            borderRadius: 'var(--radius-sm)',
          }}
          className="win-btn win-close-btn"
        >
          <X size={15} />
        </button>
      </div>
    </header>
  );
};
