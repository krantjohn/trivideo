import React, { useState, useEffect, useCallback } from 'react';
import { History, RotateCw, Play, FolderOpen, Trash2, ChevronDown, ChevronUp, CheckCircle2, XCircle, Ban } from 'lucide-react';
import { DownloadHistoryRecord } from '../../types';
import { triVideoService } from '../services/api';

interface DownloadHistoryPanelProps {
  onRetryStarted: (task: any) => void;
  onOpenFolder: (targetPath?: string) => void;
}

const PLATFORM_SHORT: Record<string, string> = {
  douyin: '抖音',
  bilibili: 'B站',
  xiaohongshu: '小红书',
  youtube: 'YT',
  kuaishou: '快手',
};

function formatSize(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  return Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const DownloadHistoryPanel: React.FC<DownloadHistoryPanelProps> = ({
  onRetryStarted,
  onOpenFolder,
}) => {
  const [expanded, setExpanded] = useState(true);
  const [records, setRecords] = useState<DownloadHistoryRecord[]>([]);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(async () => {
    try {
      const list = await triVideoService.getDownloadHistory();
      if (Array.isArray(list)) setRecords(list);
    } catch {}
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  // Refresh list whenever any download finishes/fails/cancels
  useEffect(() => {
    const unsub = triVideoService.onMediaDownloadProgress((t) => {
      if (t.status === 'completed' || t.status === 'error' || t.status === 'cancelled') {
        setTimeout(load, 200);
      }
    });
    return unsub;
  }, [load]);

  useEffect(() => {
    if (!confirmClear) return;
    const t = setTimeout(() => setConfirmClear(false), 3000);
    return () => clearTimeout(t);
  }, [confirmClear]);

  const handleRetry = async (rec: DownloadHistoryRecord) => {
    setRetryingId(rec.id);
    try {
      const task = await triVideoService.retryDownload(rec.id);
      if (task) onRetryStarted(task);
      await load();
    } catch {} finally {
      setRetryingId(null);
    }
  };

  const handleDelete = async (id: string) => {
    await triVideoService.removeDownloadHistoryItem(id);
    setRecords((prev) => prev.filter((r) => r.id !== id));
  };

  const handleClear = async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    await triVideoService.clearDownloadHistory();
    setRecords([]);
    setConfirmClear(false);
  };

  return (
    <div
      data-id="download-history-panel"
      style={{
        border: '1px solid var(--border-subtle)',
        borderRadius: 'var(--radius-md)',
        backgroundColor: 'var(--bg-secondary)',
        overflow: 'hidden',
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 12px',
          cursor: 'pointer',
        }}
        onClick={() => setExpanded((e) => !e)}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12px', fontWeight: 600, color: 'var(--text-primary)' }}>
          <History size={14} color="var(--accent-primary)" />
          <span>下载历史记录</span>
          <span style={{ fontSize: '11px', color: 'var(--text-muted)', fontWeight: 500 }}>({records.length})</span>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }} onClick={(e) => e.stopPropagation()}>
          {records.length > 0 && (
            <button
              type="button"
              data-id="btn-clear-download-history"
              onClick={handleClear}
              style={{
                padding: '2px 8px',
                borderRadius: '4px',
                fontSize: '11px',
                color: confirmClear ? '#fff' : 'var(--text-muted)',
                backgroundColor: confirmClear ? 'var(--status-danger)' : 'transparent',
                border: '1px solid var(--border-subtle)',
                cursor: 'pointer',
              }}
            >
              {confirmClear ? '确认清空' : '清空'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setExpanded((e) => !e)}
            style={{ display: 'flex', padding: '2px', background: 'transparent', border: 'none', color: 'var(--text-muted)', cursor: 'pointer' }}
          >
            {expanded ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
          </button>
        </div>
      </div>

      {expanded && (
        <div style={{ maxHeight: '180px', overflowY: 'auto', borderTop: '1px solid var(--border-subtle)' }}>
          {records.length === 0 ? (
            <div style={{ padding: '14px 12px', textAlign: 'center', fontSize: '11px', color: 'var(--text-muted)' }}>
              暂无下载记录，完成的下载会自动保存在这里，重启软件也不会丢失
            </div>
          ) : (
            records.map((r) => {
              const isOk = r.status === 'completed';
              const isCancel = r.status === 'cancelled';
              const fileExistsTarget = isOk ? (r.outputPath || r.savedFiles?.[0] || undefined) : undefined;
              return (
                <div
                  key={r.id}
                  data-id="download-history-row"
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '8px',
                    padding: '7px 12px',
                    borderBottom: '1px solid var(--border-subtle)',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '7px', minWidth: 0, flex: 1 }}>
                    {isOk && <CheckCircle2 size={14} color="var(--status-success)" style={{ flexShrink: 0 }} />}
                    {!isOk && !isCancel && <XCircle size={14} color="var(--status-danger)" style={{ flexShrink: 0 }} />}
                    {isCancel && <Ban size={14} color="var(--text-muted)" style={{ flexShrink: 0 }} />}
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div
                        style={{
                          fontSize: '12px',
                          color: 'var(--text-primary)',
                          fontWeight: 500,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                        title={r.title}
                      >
                        <span style={{ color: 'var(--accent-primary)', marginRight: '5px', fontSize: '11px' }}>
                          [{PLATFORM_SHORT[r.platform] || r.platform}]
                        </span>
                        {r.title}
                      </div>
                      <div style={{ fontSize: '10px', color: 'var(--text-muted)', marginTop: '1px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={r.error || r.outputPath}>
                        {isOk
                          ? `${r.savedFiles && r.savedFiles.length > 1 ? r.savedFiles.length + ' 张图片' : (formatSize(r.sizeBytes) || '已保存')} · ${formatTime(r.finishedAt)}`
                          : `${isCancel ? '已取消' : (r.error || '下载失败').slice(0, 40)} · ${formatTime(r.finishedAt)}`}
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexShrink: 0 }}>
                    {isOk ? (
                      <>
                        {fileExistsTarget && r.type !== 'images' && (
                          <button
                            type="button"
                            title="直接打开播放该文件"
                            onClick={() => triVideoService.openDownloadedFile(fileExistsTarget)}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: '3px',
                              padding: '3px 8px',
                              borderRadius: 'var(--radius-full)',
                              backgroundColor: 'var(--accent-primary)',
                              color: '#fff',
                              fontSize: '10px',
                              fontWeight: 600,
                              border: 'none',
                              cursor: 'pointer',
                            }}
                          >
                            <Play size={10} fill="#fff" />
                            打开
                          </button>
                        )}
                        <button
                          type="button"
                          title="打开所在文件夹"
                          onClick={() => onOpenFolder(r.type === 'images' ? r.outputDir : fileExistsTarget)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            padding: '4px 6px',
                            borderRadius: '4px',
                            backgroundColor: 'var(--bg-surface)',
                            color: 'var(--text-secondary)',
                            border: '1px solid var(--border-subtle)',
                            cursor: 'pointer',
                          }}
                        >
                          <FolderOpen size={12} />
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        data-id="btn-retry-download"
                        disabled={retryingId === r.id}
                        onClick={() => handleRetry(r)}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px',
                          padding: '3px 8px',
                          borderRadius: 'var(--radius-full)',
                          backgroundColor: 'rgba(0, 174, 236, 0.15)',
                          color: 'var(--accent-primary)',
                          fontSize: '10px',
                          fontWeight: 600,
                          border: '1px solid var(--accent-primary)',
                          cursor: retryingId === r.id ? 'wait' : 'pointer',
                        }}
                      >
                        <RotateCw size={10} className={retryingId === r.id ? 'spin-animation' : ''} />
                        {retryingId === r.id ? '重试中' : '重试'}
                      </button>
                    )}
                    <button
                      type="button"
                      title="移除这条记录（不删除已下载文件）"
                      onClick={() => handleDelete(r.id)}
                      style={{
                        padding: '4px',
                        background: 'transparent',
                        border: 'none',
                        color: 'var(--text-muted)',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                      }}
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
};
