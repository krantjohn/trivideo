/**
 * Managed subprocess runner for yt-dlp / ffmpeg.
 * - Registers active child processes per taskId so tasks can be cancelled
 * - Kills the whole process tree on Windows (yt-dlp spawns ffmpeg children)
 * - Caps stderr buffers to avoid OOM on long runs
 * - Cleans up stale temp cookie files left behind by earlier crashes
 */

import { spawn, spawnSync, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { DownloadCancelledError, throwIfAborted } from './media-http';

export interface RunProcessOptions {
  taskId?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
  onStdout?: (chunk: string) => void;
  onStderr?: (chunk: string) => void;
  maxStderrBytes?: number;
}

export function killProcessTree(proc: ChildProcess): void {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    if (process.platform === 'win32' && proc.pid) {
      spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 5000 });
    } else {
      proc.kill('SIGKILL');
    }
  } catch {
    try { proc.kill(); } catch {}
  }
}

export class ProcessManager {
  private activeByTask: Map<string, Set<ChildProcess>> = new Map();

  public run(exePath: string, args: string[], options: RunProcessOptions = {}): Promise<void> {
    throwIfAborted(options.signal);
    const { taskId, signal, timeoutMs = 30 * 60 * 1000, onStdout, onStderr } = options;
    const maxStderr = options.maxStderrBytes ?? 64 * 1024;

    return new Promise<void>((resolve, reject) => {
      let settled = false;
      let proc: ChildProcess;

      const cleanup = () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (taskId) {
          const set = this.activeByTask.get(taskId);
          if (set) {
            set.delete(proc);
            if (set.size === 0) this.activeByTask.delete(taskId);
          }
        }
      };

      const finish = (err: Error | null) => {
        if (settled) return;
        settled = true;
        cleanup();
        if (err) reject(err);
        else resolve();
      };

      const onAbort = () => {
        if (proc) killProcessTree(proc);
        finish(new DownloadCancelledError());
      };

      try {
        proc = spawn(exePath, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      } catch (e: any) {
        reject(e instanceof Error ? e : new Error(String(e)));
        return;
      }

      if (taskId) {
        if (!this.activeByTask.has(taskId)) this.activeByTask.set(taskId, new Set());
        this.activeByTask.get(taskId)!.add(proc);
      }

      if (signal?.aborted) {
        killProcessTree(proc);
        finish(new DownloadCancelledError());
        return;
      }
      signal?.addEventListener('abort', onAbort, { once: true });

      const timer = setTimeout(() => {
        if (proc) killProcessTree(proc);
        finish(new Error('子进程执行超时已终止'));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      let stderrBuf = '';
      proc.stderr?.on('data', (d: Buffer) => {
        const s = d.toString('utf-8');
        stderrBuf = (stderrBuf + s).slice(-maxStderr);
        if (onStderr) {
          try { onStderr(s); } catch {}
        }
      });
      proc.stdout?.on('data', (d: Buffer) => {
        if (onStdout) {
          try { onStdout(d.toString('utf-8')); } catch {}
        }
      });
      proc.on('error', (err) => {
        finish(signal?.aborted ? new DownloadCancelledError() : err);
      });
      proc.on('close', (code) => {
        if (signal?.aborted) {
          finish(new DownloadCancelledError());
        } else if (code === 0) {
          finish(null);
        } else {
          finish(new Error(stderrBuf.trim().slice(-400) || `子进程退出码 ${code}`));
        }
      });
    });
  }

  public cancelTask(taskId: string): boolean {
    const set = this.activeByTask.get(taskId);
    if (!set || set.size === 0) return false;
    for (const proc of set) killProcessTree(proc);
    this.activeByTask.delete(taskId);
    return true;
  }

  public killAll(): void {
    for (const set of this.activeByTask.values()) {
      for (const proc of set) killProcessTree(proc);
    }
    this.activeByTask.clear();
  }
}

/**
 * Remove orphaned temp files from previous runs (cookies, partial audio/video temp files).
 */
export function cleanupStaleMediaTempFiles(tempDir: string = os.tmpdir(), maxAgeMs: number = 60 * 60 * 1000): number {
  let removed = 0;
  try {
    const now = Date.now();
    for (const name of fs.readdirSync(tempDir)) {
      if (
        /^trivideo-cookies-[a-z]+-\d+\.txt$/.test(name) ||
        /^trivideo-(?:audio-src|v|a)-\d+\.[a-z0-9]+$/.test(name)
      ) {
        const full = path.join(tempDir, name);
        try {
          const st = fs.statSync(full);
          if (now - st.mtimeMs >= maxAgeMs) {
            fs.unlinkSync(full);
            removed++;
          }
        } catch {}
      }
    }
  } catch {}
  return removed;
}
