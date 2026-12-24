import React, { useState, useEffect, useMemo } from 'react';
import { Star, Trash2, Play, ExternalLink, Search, Plus, Clock, User } from 'lucide-react';
import { BookmarkItem, PlatformId, PlatformConfig } from '../../types';

interface FavoritesViewProps {
  bookmarks: BookmarkItem[];
  platforms: PlatformConfig[];
  onOpenBookmark: (item: BookmarkItem) => void;
  onDeleteBookmark: (id: string) => void;
  onAddCurrent: () => void;
}

const PLATFORM_LABELS: Record<PlatformId, string> = {
  bilibili: 'B站',
  douyin: '抖音',
  xiaohongshu: '小红书',
  youtube: 'YouTube',
  kuaishou: '快手',
};

export const FavoritesView: React.FC<FavoritesViewProps> = ({
  bookmarks,
  platforms,
  onOpenBookmark,
  onDeleteBookmark,
  onAddCurrent,
}) => {
  const [filterPlatform, setFilterPlatform] = useState<'all' | PlatformId>('all');
  const [keyword, setKeyword] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest'>('newest');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = setTimeout(() => setConfirmDeleteId(null), 3000);
    return () => clearTimeout(t);
  }, [confirmDeleteId]);

  const brandColorMap = useMemo(() => {
    const map: Record<string, string> = {};
    for (const p of platforms) map[p.id] = p.brandColor || '#00AEEC';
    return map;
  }, [platforms]);

  const filtered = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const list = bookmarks.filter((b) => {
      if (filterPlatform !== 'all' && b.platform !== filterPlatform) return false;
      if (!kw) return true;
      return (
        (b.title || '').toLowerCase().includes(kw) ||
        (b.author || '').toLowerCase().includes(kw) ||
        (b.url || '').toLowerCase().includes(kw)
      );
    });
    return [...list].sort((a, b) => (sortBy === 'newest' ? b.createdAt - a.createdAt : a.createdAt - b.createdAt));
  }, [bookmarks, filterPlatform, keyword, sortBy]);

  return (
    <div
      data-id="favorites-view"
      style={{
        position: 'absolute',
        inset: 0,
        overflowY: 'auto',
        backgroundColor: 'var(--bg-primary)',
        padding: '20px 24px 40px',
        zIndex: 5,
      }}
      className="no-drag"
    >
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '12px',
          marginBottom: '16px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
          <Star size={22} color="#f59e0b" fill="#f59e0b" />
          <div>
            <div style={{ fontSize: '18px', fontWeight: 700, color: 'var(--text-primary)' }}>
              我的收藏夹
              <span style={{ marginLeft: '8px', fontSize: '12px', color: 'var(--text-muted)', fontWeight: 500 }}>
                共 {bookmarks.length} 条 · 显示 {filtered.length} 条
              </span>
            </div>
            <div style={{ fontSize: '12px', color: 'var(--text-muted)', marginTop: '2px' }}>
              点击卡片即可在对应平台直接打开收藏时的那条视频 / 笔记，快捷键 Ctrl+D 收藏当前作品
            </div>
          </div>
        </div>

        <button
          type="button"
          data-id="btn-fav-add-current"
          onClick={onAddCurrent}
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '6px',
            padding: '8px 14px',
            borderRadius: 'var(--radius-full)',
            backgroundColor: 'var(--accent-primary)',
            color: '#fff',
            fontSize: '12px',
            fontWeight: 600,
            cursor: 'pointer',
            border: 'none',
          }}
          className="hover-btn"
        >
          <Plus size={14} />
          <span>收藏当前播放的作品</span>
        </button>
      </div>

      {/* Filter & Search Bar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '10px',
          marginBottom: '18px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setFilterPlatform('all')}
            style={{
              padding: '5px 12px',
              borderRadius: 'var(--radius-full)',
              fontSize: '12px',
              fontWeight: 600,
              backgroundColor: filterPlatform === 'all' ? 'var(--bg-surface-active)' : 'var(--bg-secondary)',
              color: filterPlatform === 'all' ? 'var(--accent-primary)' : 'var(--text-secondary)',
              border: filterPlatform === 'all' ? '1px solid var(--accent-primary)' : '1px solid var(--border-subtle)',
              cursor: 'pointer',
            }}
          >
            全部平台
          </button>
          {(['douyin', 'bilibili', 'xiaohongshu', 'kuaishou', 'youtube'] as PlatformId[]).map((pid) => (
            <button
              key={pid}
              type="button"
              onClick={() => setFilterPlatform(pid)}
              style={{
                padding: '5px 12px',
                borderRadius: 'var(--radius-full)',
                fontSize: '12px',
                fontWeight: 600,
                backgroundColor: filterPlatform === pid ? `${brandColorMap[pid]}22` : 'var(--bg-secondary)',
                color: filterPlatform === pid ? brandColorMap[pid] : 'var(--text-secondary)',
                border: filterPlatform === pid ? `1px solid ${brandColorMap[pid]}` : '1px solid var(--border-subtle)',
                cursor: 'pointer',
              }}
            >
              {PLATFORM_LABELS[pid]}
            </button>
          ))}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '6px',
              padding: '5px 10px',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-subtle)',
            }}
          >
            <Search size={14} color="var(--text-muted)" />
            <input
              type="text"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
              placeholder="搜索标题或作者..."
              style={{
                border: 'none',
                outline: 'none',
                background: 'transparent',
                color: 'var(--text-primary)',
                fontSize: '12px',
                width: '160px',
              }}
            />
          </div>
          <button
            type="button"
            onClick={() => setSortBy((s) => (s === 'newest' ? 'oldest' : 'newest'))}
            style={{
              padding: '5px 10px',
              borderRadius: 'var(--radius-md)',
              backgroundColor: 'var(--bg-secondary)',
              border: '1px solid var(--border-subtle)',
              color: 'var(--text-secondary)',
              fontSize: '12px',
              cursor: 'pointer',
            }}
          >
            {sortBy === 'newest' ? '最新收藏优先' : '最早收藏优先'}
          </button>
        </div>
      </div>

      {/* Card Grid */}
      {filtered.length === 0 ? (
        <div
          style={{
            textAlign: 'center',
            padding: '80px 20px',
            color: 'var(--text-muted)',
          }}
        >
          <Star size={48} color="#f59e0b" style={{ opacity: 0.4, marginBottom: '12px' }} />
          <div style={{ fontSize: '15px', fontWeight: 600, color: 'var(--text-secondary)', marginBottom: '6px' }}>
            {bookmarks.length === 0 ? '还没有收藏任何作品' : '没有符合筛选条件的收藏'}
          </div>
          <div style={{ fontSize: '12px' }}>
            刷到喜欢的视频时，点击顶栏 ⭐ 按钮（或按 Ctrl+D），即可保存视频链接、封面和作者信息
          </div>
        </div>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))',
            gap: '16px',
          }}
        >
          {filtered.map((b) => {
            const pColor = brandColorMap[b.platform] || '#00AEEC';
            return (
              <div
                key={b.id}
                data-id="favorite-card"
                onClick={() => onOpenBookmark(b)}
                style={{
                  backgroundColor: 'var(--bg-card)',
                  borderRadius: 'var(--radius-lg)',
                  border: '1px solid var(--border-subtle)',
                  overflow: 'hidden',
                  cursor: 'pointer',
                  display: 'flex',
                  flexDirection: 'column',
                  transition: 'transform 0.15s ease, box-shadow 0.15s ease',
                  position: 'relative',
                }}
                className="hover-card"
              >
                {/* Cover */}
                <div
                  style={{
                    position: 'relative',
                    width: '100%',
                    height: '138px',
                    backgroundColor: `${pColor}18`,
                    overflow: 'hidden',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {b.coverUrl ? (
                    <img
                      src={b.coverUrl}
                      alt={b.title}
                      referrerPolicy="no-referrer"
                      loading="lazy"
                      onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                  ) : null}
                  <div
                    style={{
                      position: 'absolute',
                      inset: 0,
                      background: 'linear-gradient(to top, rgba(0,0,0,0.55), transparent 50%)',
                      display: 'flex',
                      alignItems: 'flex-end',
                      justifyContent: 'space-between',
                      padding: '8px 10px',
                    }}
                  >
                    <span
                      style={{
                        padding: '2px 7px',
                        borderRadius: '4px',
                        backgroundColor: pColor,
                        color: '#fff',
                        fontSize: '11px',
                        fontWeight: 600,
                      }}
                    >
                      {PLATFORM_LABELS[b.platform] || b.platform}
                    </span>
                    {b.duration && (
                      <span style={{ color: '#fff', fontSize: '11px', fontWeight: 600, textShadow: '0 1px 2px rgba(0,0,0,0.8)' }}>
                        {b.duration}
                      </span>
                    )}
                  </div>
                </div>

                {/* Info */}
                <div style={{ padding: '10px 12px', flex: 1, display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  <div
                    style={{
                      fontSize: '13px',
                      fontWeight: 600,
                      color: 'var(--text-primary)',
                      lineHeight: 1.4,
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                      minHeight: '36px',
                    }}
                  >
                    {b.title}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', fontSize: '11px', color: 'var(--text-muted)' }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '4px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '120px' }}>
                      <User size={11} />
                      {b.author || '未知作者'}
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                      <Clock size={10} />
                      {new Date(b.createdAt).toLocaleDateString()}
                    </span>
                  </div>

                  <div
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '4px' }}
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() => onOpenBookmark(b)}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        padding: '4px 10px',
                        borderRadius: 'var(--radius-full)',
                        backgroundColor: `${pColor}22`,
                        color: pColor,
                        fontSize: '11px',
                        fontWeight: 600,
                        border: 'none',
                        cursor: 'pointer',
                      }}
                    >
                      <Play size={11} fill={pColor} />
                      打开播放
                    </button>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                      <button
                        type="button"
                        title="在系统浏览器打开"
                        onClick={() => { if (b.url) window.open(b.url, '_blank'); }}
                        style={{
                          padding: '4px 6px',
                          borderRadius: '4px',
                          color: 'var(--text-muted)',
                          background: 'transparent',
                          border: 'none',
                          cursor: 'pointer',
                        }}
                      >
                        <ExternalLink size={13} />
                      </button>
                      <button
                        type="button"
                        title={confirmDeleteId === b.id ? '再次点击确认删除' : '删除收藏'}
                        onClick={() => {
                          if (confirmDeleteId === b.id) {
                            onDeleteBookmark(b.id);
                            setConfirmDeleteId(null);
                          } else {
                            setConfirmDeleteId(b.id);
                          }
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '3px',
                          padding: '4px 6px',
                          borderRadius: '4px',
                          color: confirmDeleteId === b.id ? '#ef4444' : 'var(--text-muted)',
                          backgroundColor: confirmDeleteId === b.id ? 'rgba(239,68,68,0.12)' : 'transparent',
                          border: 'none',
                          cursor: 'pointer',
                          fontSize: '11px',
                        }}
                      >
                        <Trash2 size={13} />
                        {confirmDeleteId === b.id && <span>确认</span>}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
