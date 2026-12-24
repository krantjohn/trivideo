import React, { useState, useEffect } from 'react';
import {
  Download,
  Video,
  Music,
  Image as ImageIcon,
  FolderOpen,
  RefreshCw,
  X,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Cpu,
  Monitor,
  Wrench,
  Star,
} from 'lucide-react';
import { DownloadHistoryPanel } from './DownloadHistoryPanel';
import {
  PlatformId,
  PlatformConfig,
  LayoutMode,
  SplitConfig,
  SniffedMediaInfo,
  BinaryToolStatus,
  MediaDownloadTask,
  MediaDownloadType,
  MediaEngineType,
} from '../../types';

interface DownloadModalProps {
  isOpen: boolean;
  onClose: () => void;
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

export const DownloadModal: React.FC<DownloadModalProps> = ({
  isOpen,
  onClose,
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

  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const getPlatformConfig = (pid?: PlatformId) =>
    platforms.find((p) => p.id === pid) || platforms[0];

  const currentPlatformCfg = getPlatformConfig(sniffedInfo?.platform);

  // Build visible screen options for multi-pane mode
  const rawPanes = splitConfig.panes && splitConfig.panes.length > 0
    ? splitConfig.panes
    : [
        { id: 'pane-1', platform: splitConfig.leftPlatform || 'bilibili' },
        { id: 'pane-2', platform: splitConfig.rightPlatform || 'youtube' },
      ];

  const paneCount =
    layoutMode === 'quad' ? 4 : layoutMode === 'triple' ? 3 : layoutMode === 'split' ? 2 : 1;
  const visibleScreenPanes = rawPanes.slice(0, paneCount);

  const isDownloading =
    activeTask?.status === 'downloading' || activeTask?.status === 'merging';

  const isImageHighlighted = Boolean(
    sniffedInfo?.isImagePost || (sniffedInfo?.imageUrls && sniffedInfo.imageUrls.length > 0)
  );

  const handleTrigger = (type: MediaDownloadType) => {
    if (isDownloading) return;
    const preferred = engineChoice === 'auto' ? undefined : engineChoice;
    onStartDownload(type, preferred);
  };

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        backgroundColor: 'rgba(0, 0, 0, 0.65)',
        backdropFilter: 'blur(6px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 110,
      }}
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        data-id="download-options-modal"
        style={{
          width: '540px',
          maxWidth: '92vw',
          maxHeight: '90vh',
          backgroundColor: 'var(--bg-card)',
          borderRadius: 'var(--radius-xl)',
          border: '1px solid var(--border-normal)',
          boxShadow: 'var(--shadow-lg)',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
          animation: 'fadeIn 0.18s ease-out',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* 1. Header */}
        <div
          style={{
            padding: '14px 18px',
            backgroundColor: 'var(--bg-secondary)',
            borderBottom: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <div
              style={{
                width: '28px',
                height: '28px',
                borderRadius: 'var(--radius-md)',
                backgroundColor: 'rgba(0, 174, 236, 0.15)',
                color: 'var(--accent-primary)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <Download size={16} />
            </div>
            <div>
              <div style={{ fontSize: '14px', fontWeight: 700, color: 'var(--text-primary)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span>单次媒体嗅探与无水印下载</span>
                {sniffedInfo && (
                  <span
                    style={{
                      fontSize: '11px',
                      padding: '1px 8px',
                      borderRadius: 'var(--radius-full)',
                      backgroundColor: `${currentPlatformCfg?.brandColor || '#00AEEC'}22`,
                      color: currentPlatformCfg?.brandColor || 'var(--accent-primary)',
                      border: `1px solid ${currentPlatformCfg?.brandColor || '#00AEEC'}55`,
                      fontWeight: 600,
                    }}
                  >
                    {sniffedInfo.paneLabel}
                  </span>
                )}
              </div>
              <div style={{ fontSize: '11px', color: 'var(--text-muted)' }}>
                纯本地单次手动解析 · 引擎 A (网页流直提) + 引擎 B (yt-dlp/FFmpeg) 双核驱动
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
            <button
              type="button"
              onClick={() => onRefreshSniff(selectedPaneId)}
              disabled={isSniffing}
              title="重新嗅探当前窗口媒体流"
              style={{
                padding: '6px',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--text-secondary)',
                cursor: isSniffing ? 'not-allowed' : 'pointer',
              }}
              className="hover-btn"
            >
              <RefreshCw size={15} className={isSniffing ? 'spin-animation' : ''} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="关闭面板"
              style={{
                padding: '6px',
                borderRadius: 'var(--radius-sm)',
                color: 'var(--text-secondary)',
                cursor: 'pointer',
              }}
              className="hover-btn"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* 2. Multi-Pane Screen Selector (shown when in split / triple / quad mode) */}
        {layoutMode !== 'single' && (
          <div
            style={{
              padding: '10px 18px',
              backgroundColor: 'var(--bg-surface)',
              borderBottom: '1px solid var(--border-subtle)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', color: 'var(--text-secondary)', fontWeight: 500 }}>
              <Monitor size={14} color="var(--accent-primary)" />
              <span>目标分屏窗口：</span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
              {visibleScreenPanes.map((pane, idx) => {
                const pCfg = getPlatformConfig(pane.platform);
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
                      display: 'flex',
                      alignItems: 'center',
                      gap: '5px',
                      padding: '4px 10px',
                      borderRadius: 'var(--radius-full)',
                      backgroundColor: isSelected ? 'var(--bg-surface-active)' : 'var(--bg-secondary)',
                      color: isSelected ? 'var(--text-primary)' : 'var(--text-secondary)',
                      border: isSelected
                        ? `1.5px solid ${pCfg?.brandColor || 'var(--accent-primary)'}`
                        : '1px solid var(--border-subtle)',
                      fontSize: '11px',
                      fontWeight: isSelected ? 600 : 500,
                      cursor: 'pointer',
                    }}
                    className="hover-btn"
                  >
                    <span
                      style={{
                        width: '6px',
                        height: '6px',
                        borderRadius: '50%',
                        backgroundColor: pCfg?.brandColor || 'var(--accent-primary)',
                      }}
                    />
                    <span>
                      屏幕 {idx + 1} ({pCfg?.name || pane.platform})
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* 3. Sniffed Media Info Body */}
        <div style={{ padding: '16px 18px', display: 'flex', flexDirection: 'column', gap: '14px', overflowY: 'auto', flex: '1 1 auto' }}>
          <div
            style={{
              padding: '12px 14px',
              borderRadius: 'var(--radius-lg)',
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              flexDirection: 'column',
              gap: '6px',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
              <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 600 }}>
                当前嗅探到的媒体标题
              </span>
              {sniffedInfo?.qualityLabel && (
                <span
                  style={{
                    fontSize: '11px',
                    color: isImageHighlighted ? '#f59e0b' : 'var(--status-success)',
                    fontWeight: 600,
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                  }}
                >
                  <Sparkles size={12} />
                  <span>{sniffedInfo.qualityLabel}</span>
                </span>
              )}
            </div>

            <div
              style={{
                fontSize: '14px',
                fontWeight: 600,
                color: 'var(--text-primary)',
                lineHeight: 1.4,
                wordBreak: 'break-word',
              }}
            >
              {isSniffing ? '正在嗅探当前焦点窗口媒体流...' : sniffedInfo?.title || '未获取到媒体标题'}
            </div>

            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                fontSize: '11px',
                color: 'var(--text-muted)',
                gap: '12px',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '340px' }}>
                {sniffedInfo?.author ? `作者: ${sniffedInfo.author} · ` : ''}
                {sniffedInfo?.pageUrl || ''}
              </span>
              {sniffedInfo?.imageUrls && sniffedInfo.imageUrls.length > 0 && (
                <span style={{ color: '#f59e0b', fontWeight: 600, flexShrink: 0 }}>
                  共检测到 {sniffedInfo.imageUrls.length} 张原图
                </span>
              )}
              {sniffedInfo && onBookmarkCurrent && (
                <button
                  type="button"
                  data-id="btn-bookmark-from-modal"
                  onClick={onBookmarkCurrent}
                  title="收藏当前作品（带封面与直达链接）"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    marginTop: '4px',
                    alignSelf: 'flex-start',
                    padding: '3px 10px',
                    borderRadius: 'var(--radius-full)',
                    backgroundColor: 'rgba(245, 158, 11, 0.14)',
                    border: '1px solid rgba(245, 158, 11, 0.4)',
                    color: '#f59e0b',
                    fontSize: '11px',
                    fontWeight: 600,
                    cursor: 'pointer',
                  }}
                >
                  <Star size={12} color="#f59e0b" />
                  <span>收藏此作品</span>
                </button>
              )}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px' }}>
            {/* Button 1: Download Watermark-Free Video */}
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
                padding: '14px 10px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: 'var(--bg-surface)',
                border: '1.5px solid var(--accent-primary)',
                color: 'var(--text-primary)',
                cursor: isDownloading ? 'not-allowed' : 'pointer',
                opacity: isDownloading ? 0.6 : 1,
                boxShadow: '0 2px 10px rgba(0, 174, 236, 0.15)',
                transition: 'all 0.15s ease',
              }}
              className="hover-btn"
            >
              <Video size={20} color="var(--accent-primary)" />
              <span style={{ fontSize: '13px', fontWeight: 700 }}>下载无水印视频</span>
              <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                最高画质 .mp4 自动合并
              </span>
            </button>

            {/* Button 2: Extract Audio Only */}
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
                padding: '14px 10px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: 'var(--bg-surface)',
                border: '1.5px solid var(--border-normal)',
                color: 'var(--text-primary)',
                cursor: isDownloading ? 'not-allowed' : 'pointer',
                opacity: isDownloading ? 0.6 : 1,
                transition: 'all 0.15s ease',
              }}
              className="hover-btn"
            >
              <Music size={20} color="#10b981" />
              <span style={{ fontSize: '13px', fontWeight: 700 }}>仅提取音频</span>
              <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                高音质原声 .mp3 / .m4a
              </span>
            </button>

            {/* Button 3: Save High-Res Images (Highlighted when image post detected!) */}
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
                padding: '14px 10px',
                borderRadius: 'var(--radius-lg)',
                backgroundColor: isImageHighlighted ? 'rgba(245, 158, 11, 0.14)' : 'var(--bg-surface)',
                border: isImageHighlighted
                  ? '1.5px solid #f59e0b'
                  : '1.5px solid var(--border-normal)',
                color: 'var(--text-primary)',
                cursor: isDownloading ? 'not-allowed' : 'pointer',
                opacity: isDownloading ? 0.6 : 1,
                boxShadow: isImageHighlighted ? '0 0 14px rgba(245, 158, 11, 0.35)' : 'none',
                position: 'relative',
                transition: 'all 0.15s ease',
              }}
              className="hover-btn"
            >
              {isImageHighlighted && (
                <span
                  style={{
                    position: 'absolute',
                    top: '-7px',
                    right: '8px',
                    padding: '1px 6px',
                    borderRadius: 'var(--radius-full)',
                    backgroundColor: '#f59e0b',
                    color: '#ffffff',
                    fontSize: '10px',
                    fontWeight: 700,
                  }}
                >
                  图文高亮 ({sniffedInfo?.imageUrls?.length || 1})
                </span>
              )}
              <ImageIcon size={20} color={isImageHighlighted ? '#f59e0b' : 'var(--text-secondary)'} />
              <span
                style={{
                  fontSize: '13px',
                  fontWeight: 700,
                  color: isImageHighlighted ? '#f59e0b' : 'var(--text-primary)',
                }}
              >
                保存高清图片
              </span>
              <span style={{ fontSize: '10px', color: 'var(--text-muted)' }}>
                {isImageHighlighted
                  ? `一键存 ${sniffedInfo?.imageUrls?.length || 1} 张无水印原图`
                  : '无水印原图 .jpg/.png'}
              </span>
            </button>
          </div>

          {/* 5. Dual-Engine Mode & Local bin/ Tool Status */}
          <div
            style={{
              padding: '10px 12px',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-subtle)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: '8px',
              flexWrap: 'wrap',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px' }}>
              <Cpu size={13} color="var(--accent-primary)" />
              <span style={{ color: 'var(--text-secondary)', fontWeight: 600 }}>解析引擎：</span>
              {(['auto', 'engine-a', 'engine-b'] as const).map((mode) => {
                const label =
                  mode === 'auto'
                    ? '智能双擎'
                    : mode === 'engine-a'
                    ? '引擎A (嗅探直提)'
                    : '引擎B (yt-dlp)';
                const active = engineChoice === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => setEngineChoice(mode)}
                    style={{
                      padding: '2px 8px',
                      borderRadius: 'var(--radius-sm)',
                      backgroundColor: active ? 'var(--bg-surface-active)' : 'transparent',
                      color: active ? 'var(--accent-primary)' : 'var(--text-muted)',
                      border: active ? '1px solid var(--accent-primary)' : '1px solid transparent',
                      fontSize: '11px',
                      fontWeight: active ? 600 : 500,
                      cursor: 'pointer',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '11px' }}>
              <span style={{ color: binaryStatus?.ytdlpAvailable ? 'var(--status-success)' : 'var(--text-muted)' }}>
                yt-dlp: {binaryStatus?.ytdlpAvailable ? '已就绪' : '未配置'}
              </span>
              <span style={{ color: binaryStatus?.ffmpegAvailable ? 'var(--status-success)' : 'var(--text-muted)' }}>
                FFmpeg: {binaryStatus?.ffmpegAvailable ? '已就绪' : '未配置'}
              </span>
              {(!binaryStatus?.ytdlpAvailable || !binaryStatus?.ffmpegAvailable) && (
                <button
                  type="button"
                  onClick={onInstallBinaries}
                  disabled={isInstallingBinaries}
                  title="自动检测或下载 yt-dlp 到本地 bin/ 目录"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '4px',
                    padding: '2px 8px',
                    borderRadius: 'var(--radius-sm)',
                    backgroundColor: 'var(--bg-surface)',
                    border: '1px solid var(--border-normal)',
                    color: 'var(--text-primary)',
                    fontSize: '11px',
                    cursor: isInstallingBinaries ? 'not-allowed' : 'pointer',
                  }}
                  className="hover-btn"
                >
                  <Wrench size={11} />
                  <span>{isInstallingBinaries ? '配置中...' : '配置 bin/'}</span>
                </button>
              )}
            </div>
          </div>

          {/* 6. Inline Progress Feedback inside Modal */}
          {activeTask && (
            <DownloadProgressBar
              task={activeTask}
              onOpenFolder={() => onOpenFolder(activeTask.outputPath)}
              onCancel={onCancelTask ? () => onCancelTask(activeTask.taskId) : undefined}
            />
          )}

          {/* 7. Persistent Download History (retry, open file, open folder) */}
          <DownloadHistoryPanel
            onRetryStarted={() => {}}
            onOpenFolder={onOpenFolder}
          />
        </div>

        {/* Footer */}
        <div
          style={{
            padding: '10px 18px',
            backgroundColor: 'var(--bg-secondary)',
            borderTop: '1px solid var(--border-subtle)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            fontSize: '11px',
            color: 'var(--text-muted)',
          }}
        >
          <span>可随时关闭此弹窗，下载将在底部非阻塞继续执行</span>
          <button
            type="button"
            onClick={() => onOpenFolder()}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '5px',
              padding: '4px 10px',
              borderRadius: 'var(--radius-sm)',
              backgroundColor: 'var(--bg-surface)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              fontSize: '11px',
              cursor: 'pointer',
            }}
            className="hover-btn"
          >
            <FolderOpen size={12} />
            <span>打开下载文件夹</span>
          </button>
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

      {/* Progress Track */}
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
