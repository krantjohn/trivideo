import React, { useState, useEffect } from 'react';
import { Power, PanelBottom, X, HelpCircle, Check } from 'lucide-react';
import { ThemeId } from '../types';

export const CloseConfirmApp: React.FC = () => {
  const [remember, setRemember] = useState(false);
  const [themeReady, setThemeReady] = useState(false);

  useEffect(() => {
    const theme = (new URLSearchParams(window.location.search).get('theme') || 'dark') as ThemeId;
    document.documentElement.setAttribute('data-theme', theme);
    setThemeReady(true);

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        respond('cancel', false);
      } else if (e.key === 'Enter') {
        respond('exit', remember);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remember]);

  const respond = (action: 'exit' | 'tray' | 'cancel', mem: boolean) => {
    if (window.triVideoAPI.respondCloseDialog) {
      Promise.resolve(window.triVideoAPI.respondCloseDialog(action, mem)).catch(() => window.close());
    } else {
      window.close();
    }
  };

  return (
    <div
      style={{
        width: '100vw',
        height: '100vh',
        backgroundColor: 'var(--bg-card)',
        color: 'var(--text-primary)',
        fontFamily: 'var(--font-family, "Segoe UI", "Microsoft YaHei", sans-serif)',
        padding: '18px 20px',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'column',
        userSelect: 'none',
        border: '1px solid var(--border-normal)',
        borderRadius: '12px',
        overflow: 'hidden',
        boxShadow: '0 20px 48px rgba(0,0,0,0.4)',
      }}
    >
      {/* Title bar (draggable) */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          WebkitAppRegion: 'drag',
          marginBottom: '14px',
        } as React.CSSProperties}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '15px', fontWeight: 700 }}>
          <span
            style={{
              width: '26px', height: '26px', borderRadius: '8px',
              backgroundColor: 'rgba(0, 174, 236, 0.15)', color: 'var(--accent-primary)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            <HelpCircle size={16} />
          </span>
          <span>关闭窗口</span>
        </div>
        <button
          type="button"
          data-id="btn-close-dialog-x"
          onClick={() => respond('cancel', false)}
          style={{
            WebkitAppRegion: 'no-drag',
            padding: '4px', border: 'none', background: 'transparent',
            color: 'var(--text-muted)', cursor: 'pointer', borderRadius: '6px',
            display: 'flex',
          } as React.CSSProperties}
          className="hover-btn"
        >
          <X size={16} />
        </button>
      </div>

      <div style={{ fontSize: '13px', fontWeight: 600, color: 'var(--text-primary)', marginBottom: '5px' }}>
        你想要退出程序，还是保留在后台继续播放？
      </div>
      <div style={{ fontSize: '11.5px', lineHeight: 1.5, color: 'var(--text-muted)', marginBottom: '14px' }}>
        选择「保留后台」后窗口会隐藏到右下角系统托盘，并自动暂停当前视频播放。可随时在「设置 → 通用」中更改。
      </div>

      {/* Three themed action buttons */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
        <button
          type="button"
          data-id="btn-close-choose-exit"
          onClick={() => respond('exit', remember)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '10px 14px', borderRadius: '10px', cursor: 'pointer',
            backgroundColor: 'var(--accent-primary)', color: '#fff',
            border: 'none', fontSize: '13px', fontWeight: 600,
          }}
          className="hover-btn"
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Power size={15} />
            <span>退出程序</span>
          </span>
          <span style={{ fontSize: '10px', opacity: 0.85, fontWeight: 500 }}>完全关闭软件 (Enter)</span>
        </button>

        <button
          type="button"
          data-id="btn-close-choose-tray"
          onClick={() => respond('tray', remember)}
          style={{
            display: 'flex', alignItems: 'center', justifyContent: 'space-between',
            padding: '10px 14px', borderRadius: '10px', cursor: 'pointer',
            backgroundColor: 'var(--bg-secondary)', color: 'var(--text-primary)',
            border: '1px solid var(--border-normal)', fontSize: '13px', fontWeight: 600,
          }}
          className="hover-btn"
        >
          <span style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <PanelBottom size={15} color="var(--accent-primary)" />
            <span>保留后台</span>
          </span>
          <span style={{ fontSize: '10px', color: 'var(--text-muted)', fontWeight: 500 }}>自动暂停并最小化到托盘</span>
        </button>
      </div>

      {/* Footer: checkbox + cancel */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '13px' }}>
        <button
          type="button"
          role="checkbox"
          aria-checked={remember}
          data-id="checkbox-remember-choice"
          onClick={() => setRemember((r) => !r)}
          style={{
            display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer',
            fontSize: '11.5px', color: 'var(--text-secondary)',
            background: 'transparent', border: 'none', padding: '3px 4px', marginLeft: '-4px',
            borderRadius: '5px',
          }}
        >
          <span
            style={{
              width: '15px', height: '15px', borderRadius: '4px', flexShrink: 0,
              border: remember ? '1px solid var(--accent-primary)' : '1px solid var(--border-normal)',
              backgroundColor: remember ? 'var(--accent-primary)' : 'var(--bg-secondary)',
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            {remember && <Check size={11} color="#fff" />}
          </span>
          <span>记住我的选择，下次直接执行</span>
        </button>

        <button
          type="button"
          data-id="btn-close-choose-cancel"
          onClick={() => respond('cancel', false)}
          style={{
            padding: '4px 10px', borderRadius: '6px', border: 'none',
            background: 'transparent', color: 'var(--text-muted)', fontSize: '11.5px', cursor: 'pointer',
          }}
          className="hover-btn"
        >
          取消
        </button>
      </div>
      {!themeReady && <div style={{ display: 'none' }} />}
    </div>
  );
};
