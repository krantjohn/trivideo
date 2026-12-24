import React, { useState, useEffect } from 'react';
import {
  Download,
  Video,
  Music,
  Image as ImageIcon,
  FolderOpen,
  RefreshCw,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Star,
  History,
  Settings2,
  ChevronDown,
} from 'lucide-react';
import {
  PlatformConfig,
  LayoutMode,
  SplitConfig,
  SniffedMediaInfo,
  BinaryToolStatus,
  MediaDownloadTask,
  MediaDownloadType,
  MediaEngineType,
} from '../../types';
import { DownloadHistoryPanel } from './DownloadHistoryPanel';

interface DownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
  backdropImage?: string | null;
  layoutMode: LayoutMode;
  splitConfig: SplitConfig;
  platforms: PlatformConfig[];
  selectedPaneId: string;
  onSelectPane: (paneId: string) => void;
  sniffedInfo: SniffedMediaInfo | null;
  isSniffing: boolean;
  onRefreshSniff: (paneId?: string) => void;
  binaryStatus: BinaryToolStatus | null;
  onInstallBinaries: () => Promise<void>;
  isInstallingBinaries: boolean;
  activeTask: MediaDownloadTask | null;
  onStartDownload: (type: MediaDownloadType, preferredEngine?: MediaEngineType) => void;
  onOpenFolder: (targetPath?: string) => void;
  onCancelTask?: (taskId: string) => void;
  onBookmarkCurrent?: () => void;
}

const PLATFORM_TAG_COLORS: Record<string, string> = {
  douyin: '#FE2C55',
  bilibili: '#00AEEC',
  xiaohongshu: '#FF2442',
  youtube: '#FF0000',
  kuaishou: '#FF7700',
};

export const DownloadModal: React.FC<DownloadModalProps> = ({
  isOpen,
  onClose,
  backdropImage,
  layoutMode,
  splitConfig,
  platforms,
  selectedPaneId,
  onSelectPane,
  sniffedInfo,
  isSniffing,
  onRefreshSniff,
  binaryStatus,
  onInstallBinaries,
  isInstallingBinaries,
  activeTask,
  onStartDownload,
  onOpenFolder,
  onCancelTask,
  onBookmarkCurrent,
}) => {
  const [engineChoice, setEngineChoice] = useState<'auto' | MediaEngineType>('auto');
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    if (!isOpen) {
      setShowHistory(false);
      return;
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const currentPlatformCfg = platforms.find((p) => p.id === sniffedInfo?.platform) || platforms[0];
  const rawPanes = splitConfig.panes && splitConfig.panes.length > 0
    ? splitConfig.panes
    : [
        { id: 'pane-1', platform: splitConfig.leftPlatform || 'bilibili' },
        { id: 'pane-2', platform: splitConfig.rightPlatform || 'youtube' },
      ];
  const paneCount = layoutMode === 'quad' ? 4 : layoutMode === 'triple' ? 3 : layoutMode === 'split' ? 2 : 1;
  const visibleScreenPanes = rawPanes.slice(0, paneCount);

  const isDownloading = activeTask?.status === 'downloading' || activeTask?.status === 'merging';

  // Only highlight the image button for genuine image posts (never for normal videos with a cover)
  const realImageCount = sniffedInfo?.imageUrls?.length || 0;
  const isImageHighlighted = Boolean(sniffedInfo?.isImagePost && realImageCount > 0);

  const handleTrigger = (type: MediaDownloadType) => {
    if (isDownloading) return;
    const preferred = engineChoice === 'auto' ? undefined : engineChoice;
    onStartDownload(type, preferred);
  };

  const toolsReady = Boolean(binaryStatus?.ytdlpAvailable && binaryStatus?.ffmpegAvailable);
  const platformColor = PLATFORM_TAG_COLORS[sniffedInfo?.platform || ''] || 'var(--accent-primary)';

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(18, 19, 22, 0.08)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 110,
        overflow: 'hidden',
      }}
      onClick={onClose}
    >
      {/* Frosted live-frame backdrop: the captured video frame blurred so background stays bright & contextual */}
      {backdropImage && (
        <div
          style={{
            position: 'absolute',
            inset: '-40px',
            backgroundImage: `url(${backdropImage})`,
            backgroundSize: 'cover',
            backgroundPosition: 'center',
            filter: 'blur(24px) saturate(1.25) brightness(1.12)',
            transform: 'scale(1.06)',
            pointerEvents: 'none',
          }}
        />
      )}
      <div
        role="dialog"
        aria-modal="true"
        data-id="download-options-modal"
        style={{
          position: 'relative',
          zIndex: 1,
          width: '470px',
          maxWidth: '92vw',
          maxHeight: '88vh',
          backgroundColor: 'var(--bg-card)',
          borderRadius: '16px',
          border: '1px solid var(--border-subtle)',
          boxShadow: '0 20px 50px rgba(0,0,0,0.45)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          animation: 'fadeIn 0.15s ease-out',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Minimal Header */}
        <div
          style={{
            padding: '13px 16px',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15px', fontWeight: 700, color: 'var(--text-primary)' }}>
            <Download size={16} color="var(--accent-primary)" />
            <span>下载</span>
            {sniffedInfo && (
              <span
                style={{
                  fontSize: '11px',
                  padding: '1px 8px',
                  borderRadius: 'var(--radius-full)',
                  backgroundColor: `${platformColor}20`,
                  color: platformColor,
                  fontWeight: 600,
                }}
              >
                {sniffedInfo.paneLabel?.replace(/^单屏 · |^屏幕 \d+ · /, '') || currentPlatformCfg?.name}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              onClick={() => onRefreshSniff(selectedPaneId)}
              disabled={isSniffing}
              title="重新嗅探当前页面"
              style={{
                padding: '5px',
                borderRadius: '6px',
                border: 'none',
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: isSniffing ? 'not-allowed' : 'pointer',
              }}
              className="hover-btn"
            >
              <RefreshCw size={14} className={isSniffing ? 'spin-animation' : ''} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭 (Esc)"
              style={{
                padding: '5px',
                borderRadius: '6px',
                border: 'none',
                background: 'transparent',
                color: 'var(--text-muted)',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div style={{ padding: '14px 16px', display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto' }}>
          {/* 2. Compact Work Card */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: '10px',
              backgroundColor: 'var(--bg-secondary)',
              display: 'flex',
              flexDirection: 'column',
              gap: '7px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: '8px' }}>
              <div
                style={{
                  fontSize: '13px',
                  fontWeight: 600,
                  color: 'var(--text-primary)',
                  lineHeight: 1.45,
                  flex: 1,
                  minWidth: 0,
                  display: '-webkit-box',
                  WebkitLineClamp: 2,
                  WebkitBoxOrient: 'vertical',
                  overflow: 'hidden',
                }}
              >
                {isSniffing ? '正在识别当前页面...' : sniffedInfo?.title || '未获取到媒体标题'}
              </div>
              {sniffedInfo && onBookmarkCurrent && (
                <button
                  type="button"
                  data-id="btn-bookmark-from-modal"
                  onClick={onBookmarkCurrent}
                  title="收藏此作品到收藏夹"
                  style={{
                    flexShrink: 0,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    padding: '4px',
                    borderRadius: '6px',
                    border: 'none',
                    background: 'transparent',
                    color: '#f59e0b',
                    cursor: 'pointer',
                  }}
                  className="hover-btn"
                >
                  <Star size={16} color="#f59e0b" />
                </button>
              )}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-muted)', gap: '8px' }}>
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {sniffedInfo?.author ? `${sniffedInfo.author}` : currentPlatformCfg?.name || ''}
                {sniffedInfo?.duration ? ` · ${sniffedInfo.duration}` : ''}
              </span>
              {sniffedInfo?.qualityLabel && (
                <span style={{ flexShrink: 0, color: isImageHighlighted ? '#f59e0b' : 'var(--status-success)', fontWeight: 500 }}>
                  {sniffedInfo.qualityLabel}
                </span>
              )}
            </div>
          </div>

          {/* Multi-pane target selector (only in split/quad mode) */}
          {layoutMode !== 'single' && (
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '11px', color: 'var(--text-muted)' }}>
              <span>窗格</span>
              {visibleScreenPanes.map((pane, idx) => {
                const isSelected =
                  selectedPaneId === pane.id ||
                  (selectedPaneId === 'left' && pane.id === 'pane-1') ||
                  (selectedPaneId === 'right' && pane.id === 'pane-2');
                return (
                  <button
                    key={pane.id}
                    type="button"
                    onClick={() => onSelectPane(pane.id)}
                    style={{
                      padding: '3px 10px',
                      borderRadius: 'var(--radius-full)',
                      fontSize: '11px',
                      fontWeight: isSelected ? 600 : 500,
                      backgroundColor: isSelected ? 'rgba(0, 174, 236, 0.15)' : 'var(--bg-secondary)',
                      color: isSelected ? 'var(--accent-primary)' : 'var(--text-secondary)',
                      border: isSelected ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
                      cursor: 'pointer',
                    }}
                  >
                    屏幕 {idx + 1}
                  </button>
                );
              })}
            </div>
          )}

          {/* 3. Three Primary Action Buttons */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '9px' }}>
            <button
              type="button"
              data-id="btn-download-video"
              disabled={isDownloading || isSniffing}
              onClick={() => handleTrigger('video')}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                padding: '13px 6px',
                borderRadius: '12px',
                backgroundColor: isImageHighlighted ? 'var(--bg-surface)' : 'rgba(0, 174, 236, 0.12)',
                border: isImageHighlighted ? '1px solid var(--border-normal)' : '1.5px solid var(--accent-primary)',
                color: 'var(--text-primary)',
                cursor: isDownloading ? 'not-allowed' : 'pointer',
                opacity: isDownloading ? 0.6 : 1,
              }}
              className="hover-btn"
            >
              <Video size={19} color="var(--accent-primary)" />
              <span style={{ fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>下载视频</span>
              <span style={{ fontSize: '10px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>.mp4 无水印</span>
            </button>

            <button
              type="button"
              data-id="btn-download-audio"
              disabled={isDownloading || isSniffing}
              onClick={() => handleTrigger('audio')}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                padding: '13px 6px',
                borderRadius: '12px',
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-normal)',
                color: 'var(--text-primary)',
                cursor: isDownloading ? 'not-allowed' : 'pointer',
                opacity: isDownloading ? 0.6 : 1,
              }}
              className="hover-btn"
            >
              <Music size={19} color="#10b981" />
              <span style={{ fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>提取音频</span>
              <span style={{ fontSize: '10px', color: 'var(--text-muted)', whiteSpace: 'nowrap' }}>.mp3 / .m4a</span>
            </button>

            <button
              type="button"
              data-id="btn-download-images"
              disabled={isDownloading || isSniffing}
              onClick={() => handleTrigger('images')}
              style={{
                display: 'flex',
                flexDirection: 'column',
                alignItems: 'center',
                justifyContent: 'center',
                gap: '6px',
                padding: '13px 6px',
                borderRadius: '12px',
                backgroundColor: isImageHighlighted ? 'rgba(245, 158, 11, 0.12)' : 'var(--bg-surface)',
                border: isImageHighlighted ? '1.5px solid #f59e0b' : '1px solid var(--border-normal)',
                color: isImageHighlighted ? '#f59e0b' : 'var(--text-primary)',
                cursor: isDownloading ? 'not-allowed' : 'pointer',
                opacity: isDownloading ? 0.6 : 1,
              }}
              className="hover-btn"
            >
              <ImageIcon size={19} color={isImageHighlighted ? '#f59e0b' : 'var(--text-muted)'} />
              <span style={{ fontSize: '12px', fontWeight: 600, whiteSpace: 'nowrap' }}>保存图片</span>
              <span style={{ fontSize: '10px', color: isImageHighlighted ? '#f59e0b' : 'var(--text-muted)', whiteSpace: 'nowrap' }}>
                {isImageHighlighted ? `${realImageCount} 张原图` : '原图 / 封面'}
              </span>
            </button>
          </div>

          {/* 4. Inline Progress */}
          {activeTask && (
            <DownloadProgressBar
              task={activeTask}
              onOpenFolder={() => onOpenFolder(activeTask.outputPath)}
              onCancel={onCancelTask ? () => onCancelTask(activeTask.taskId) : undefined}
            />
          )}

          {/* 5. Collapsible Download History */}
          {showHistory && (
            <DownloadHistoryPanel
              onRetryStarted={() => {}}
              onOpenFolder={onOpenFolder}
            />
          )}
        </div>

        {/* 6. Minimal Footer Bar */}
        <div
          style={{
            padding: '9px 14px',
            backgroundColor: 'var(--bg-secondary)',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '8px',
            fontSize: '11px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: 0 }}>
            {/* Compact engine dropdown */}
            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <select
                value={engineChoice}
                onChange={(e) => setEngineChoice(e.target.value as 'auto' | MediaEngineType)}
                title="下载解析引擎"
                style={{
                  appearance: 'none',
                  padding: '3px 20px 3px 8px',
                  borderRadius: '6px',
                  backgroundColor: 'var(--bg-surface)',
                  border: '1px solid var(--border-subtle)',
                  color: 'var(--text-secondary)',
                  fontSize: '11px',
                  outline: 'none',
                  cursor: 'pointer',
                }}
              >
                <option value="auto">智能双擎</option>
                <option value="engine-a">引擎A 直链</option>
                <option value="engine-b">引擎B yt-dlp</option>
              </select>
              <ChevronDown size={11} color="var(--text-muted)" style={{ position: 'absolute', right: '5px', pointerEvents: 'none' }} />
            </div>

            {/* Bin status: quiet when ready, compact install action when missing */}
            {toolsReady ? (
              <span style={{ display: 'flex', alignItems: 'center', gap: '4px', color: 'var(--text-muted)' }} title="yt-dlp 与 FFmpeg 均已就绪">
                <span style={{ width: '5px', height: '5px', borderRadius: '50%', backgroundColor: 'var(--status-success)' }} />
                工具就绪
              </span>
            ) : (
              <button
                type="button"
                onClick={onInstallBinaries}
                disabled={isInstallingBinaries}
                title="自动下载 yt-dlp 与 FFmpeg 到本地 bin 目录（用于合并音视频）"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '3px',
                  padding: '3px 7px',
                  borderRadius: '6px',
                  backgroundColor: 'transparent',
                  border: '1px solid var(--border-subtle)',
                  color: isInstallingBinaries ? 'var(--text-muted)' : 'var(--accent-primary)',
                  fontSize: '11px',
                  cursor: isInstallingBinaries ? 'wait' : 'pointer',
                  whiteSpace: 'nowrap',
                }}
              >
                {isInstallingBinaries ? <Loader2 size={10} className="spin-animation" /> : <Settings2 size={10} />}
                <span>{isInstallingBinaries ? '安装中' : '配置工具'}</span>
              </button>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
            <button
              type="button"
              data-id="btn-toggle-download-history"
              onClick={() => setShowHistory((s) => !s)}
              title="查看下载历史记录"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                borderRadius: '6px',
                backgroundColor: showHistory ? 'rgba(0, 174, 236, 0.14)' : 'transparent',
                color: showHistory ? 'var(--accent-primary)' : 'var(--text-secondary)',
                fontSize: '11px',
                border: '1px solid transparent',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              <History size={13} />
              <span>历史记录</span>
            </button>
            <button
              type="button"
              onClick={() => onOpenFolder()}
              title="打开下载文件夹"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 8px',
                borderRadius: '6px',
                backgroundColor: 'var(--bg-surface)',
                border: '1px solid var(--border-subtle)',
                color: 'var(--text-secondary)',
                fontSize: '11px',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              <FolderOpen size={12} />
              <span>文件夹</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

interface DownloadProgressBarProps {
  task: MediaDownloadTask;
  onOpenFolder: () => void;
  onDismiss?: () => void;
  onCancel?: () => void;
  compact?: boolean;
}

export const DownloadProgressBar: React.FC<DownloadProgressBarProps> = ({
  task,
  onOpenFolder,
  onDismiss,
  onCancel,
  compact = false,
}) => {
  const isCompleted = task.status === 'completed';
  const isError = task.status === 'error' || task.status === 'cancelled';
  const isRunning = task.status === 'downloading' || task.status === 'merging' || task.status === 'pending';

  return (
    <div
      data-id="download-progress-bar"
      style={{
        padding: compact ? '8px 16px' : '10px 12px',
        backgroundColor: compact ? 'var(--bg-secondary)' : 'var(--bg-surface)',
        borderTop: compact ? '1px solid var(--border-normal)' : undefined,
        border: compact ? undefined : '1px solid var(--border-normal)',
        borderRadius: compact ? 0 : 'var(--radius-md)',
        display: 'flex',
        flexDirection: 'column',
        gap: '6px',
        zIndex: 80,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0, flex: 1 }}>
          {isRunning && <Loader2 size={14} className="spin-animation" color="var(--accent-primary)" />}
          {isCompleted && <CheckCircle2 size={14} color="var(--status-success)" />}
          {isError && <AlertCircle size={14} color="var(--status-danger)" />}

          <span
            style={{
              fontSize: '12px',
              fontWeight: 600,
              color: isError ? 'var(--status-danger)' : 'var(--text-primary)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            {task.statusText}
          </span>

          <span
            style={{
              fontSize: '11px',
              color: 'var(--text-muted)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
            }}
          >
            · {task.title}
          </span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          {isRunning && (
            <span style={{ fontSize: '11px', fontWeight: 700, color: 'var(--accent-primary)' }}>
              {task.percent}%
            </span>
          )}

          {isCompleted && (
            <button
              type="button"
              data-id="btn-open-download-folder"
              onClick={onOpenFolder}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '5px',
                padding: '4px 10px',
                borderRadius: 'var(--radius-full)',
                backgroundColor: 'var(--accent-primary)',
                color: '#ffffff',
                fontSize: '11px',
                fontWeight: 600,
                border: 'none',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              <FolderOpen size={12} />
              <span>一键打开所在文件夹</span>
            </button>
          )}

          {isRunning && onCancel && (
            <button
              type="button"
              data-id="btn-cancel-download"
              onClick={onCancel}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px',
                padding: '4px 10px',
                borderRadius: 'var(--radius-full)',
                backgroundColor: 'var(--bg-secondary)',
                color: 'var(--status-danger)',
                fontSize: '11px',
                fontWeight: 600,
                border: '1px solid var(--border-normal)',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              取消下载
            </button>
          )}

          {onDismiss && !isRunning && (
            <button
              type="button"
              onClick={onDismiss}
              title="关闭进度条"
              style={{
                padding: '3px',
                color: 'var(--text-muted)',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>

      <div
        style={{
          width: '100%',
          height: '4px',
          borderRadius: 'var(--radius-full)',
          backgroundColor: 'var(--bg-primary)',
          overflow: 'hidden',
        }}
      >
        <div
          style={{
            width: `${Math.max(0, Math.min(100, task.percent))}%`,
            height: '100%',
            backgroundColor: isError
              ? 'var(--status-danger)'
              : isCompleted
              ? 'var(--status-success)'
              : 'var(--accent-primary)',
            transition: 'width 0.2s ease-out',
          }}
        />
      </div>
    </div>
  );
};
