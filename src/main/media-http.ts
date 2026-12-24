/**
 * Robust HTTP(S) helpers for media downloading.
 * Fixes:
 * - response mid-stream abort/close leaving the Promise pending forever
 * - partial files being renamed to final .mp4/.png on socket failure
 * - HTML risk-control / error pages being saved with .mp4 extensions
 * - Cookie headers leaking across cross-domain redirects
 * - task cancellation (AbortSignal) leaving sockets, file handles, or .part files behind
 */

import * as https from 'https';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

export class DownloadCancelledError extends Error {
  public readonly code = 'DOWNLOAD_CANCELLED';
  constructor(message = '下载已取消') {
    super(message);
    this.name = 'DownloadCancelledError';
  }
}

export function isCancelledError(err: unknown): boolean {
  return (
    err instanceof DownloadCancelledError ||
    (err as any)?.code === 'DOWNLOAD_CANCELLED' ||
    (err as any)?.name === 'AbortError'
  );
}

export function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DownloadCancelledError();
  }
}

/**
 * Only send session cookies back to the platform's own media domains.
 * On cross-origin redirects to third-party hosts, Cookie is stripped.
 */
const COOKIE_SAFE_SUFFIXES = [
  '.douyin.com',
  '.douyinvod.com',
  '.douyinpic.com',
  '.bytevcloudcdn.com',
  '.zjcdn.com',
  '.snssdk.com',
  '.bilibili.com',
  '.bilivideo.com',
  '.hdslb.com',
  '.bilibili.tv',
  '.xiaohongshu.com',
  '.xhscdn.com',
  '.youtube.com',
  '.googlevideo.com',
  '.ytimg.com',
  '.kuaishou.com',
  '.kwimgs.com',
  '.kwaicdn.com',
  '.yximgs.com',
  'localhost',
];

export function isSafeCookieHost(hostname: string): boolean {
  const h = (hostname || '').toLowerCase().replace(/\.$/, '');
  if (!h) return false;
  if (h === '127.0.0.1' || h === '::1') return true;
  return COOKIE_SAFE_SUFFIXES.some((suffix) =>
    suffix.startsWith('.') ? h.endsWith(suffix) || h === suffix.slice(1) : h === suffix
  );
}

export function sanitizeHeadersForTarget(headers: Record<string, string>, targetUrl: URL): Record<string, string> {
  const out = { ...headers };
  for (const key of Object.keys(out)) {
    if (key.toLowerCase() === 'cookie' && !isSafeCookieHost(targetUrl.hostname)) {
      delete out[key];
    }
  }
  return out;
}

function extFromContentType(ct: string): string {
  const t = (ct || '').toLowerCase();
  if (t.includes('png')) return '.png';
  if (t.includes('webp')) return '.webp';
  if (t.includes('gif')) return '.gif';
  if (t.includes('avif')) return '.avif';
  if (t.includes('jpeg') || t.includes('jpg')) return '.jpg';
  if (t.includes('webm')) return '.webm';
  if (t.includes('mpeg') || t.includes('mp3') || t.includes('audio/mp')) return '.mp3';
  if (t.includes('mp4') || t.includes('m4a')) return '.m4a';
  return '';
}

export interface DownloadFileOptions {
  headers?: Record<string, string>;
  signal?: AbortSignal;
  timeoutMs?: number; // inactivity timeout between data chunks
  maxRedirects?: number;
  expectedKind?: 'video' | 'audio' | 'image' | 'binary';
  onProgress?: (transferred: number, total: number) => void;
}

export interface DownloadFileResult {
  bytesWritten: number;
  contentType: string;
  finalPath: string;
}

function assertMediaPayload(contentType: string, firstChunk: Buffer, expectedKind?: DownloadFileOptions['expectedKind']): void {
  const ct = (contentType || '').toLowerCase();
  const isHtmlCt = ct.includes('text/html') || ct.includes('application/xhtml');
  const isJsonCt = ct.includes('application/json');
  if (!expectedKind || expectedKind === 'binary') return;
  if (isHtmlCt || isJsonCt) {
    throw new Error(`服务器返回了非媒体内容 (${contentType || 'HTML/JSON'})，可能是登录态失效或链接已过期，请重试`);
  }
  const head = firstChunk.subarray(0, 128).toString('utf-8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html')) {
    throw new Error('服务器返回了 HTML 风控页面而非视频/图片流，请刷新页面或登录后再试');
  }
  if (expectedKind === 'image' && ct.startsWith('text/')) {
    throw new Error(`图片地址返回了文本内容 (${contentType})`);
  }
}

export function downloadFile(
  rawUrl: string,
  destPath: string,
  options: DownloadFileOptions = {}
): Promise<DownloadFileResult> {
  const { signal, timeoutMs = 30000, maxRedirects = 6, expectedKind = 'binary', onProgress } = options;
  const headers = options.headers || {};

  return new Promise<DownloadFileResult>((resolve, reject) => {
    let settled = false;
    let activeReq: http.ClientRequest | null = null;
    let activeRes: http.IncomingMessage | null = null;
    let activeStream: fs.WriteStream | null = null;
    let tmpPath = '';
    let currentDest = destPath;

    const cleanupTemp = () => {
      if (!tmpPath) return;
      try {
        if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
      } catch {}
    };

    const finish = (err: Error | null, result?: DownloadFileResult) => {
      if (settled) return;
      // Normalize any error after user cancellation to DownloadCancelledError
      if (err && signal?.aborted) err = new DownloadCancelledError();
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      try { activeReq?.destroy(); } catch {}
      if (err) {
        try { activeRes?.destroy(); } catch {}
        try { activeStream?.destroy(); } catch {}
        cleanupTemp();
        reject(err);
      } else {
        resolve(result!);
      }
    };

    const onAbort = () => {
      try { activeReq?.destroy(); } catch {}
      try { activeRes?.destroy(); } catch {}
      try { activeStream?.destroy(); } catch {}
      finish(new DownloadCancelledError());
    };

    if (signal?.aborted) {
      reject(new DownloadCancelledError());
      return;
    }
    signal?.addEventListener('abort', onAbort, { once: true });

    const doRequest = (urlStr: string, redirectDepth: number) => {
      if (settled) return;
      if (redirectDepth > maxRedirects) {
        finish(new Error('重定向次数过多'));
        return;
      }
      if (signal?.aborted) {
        onAbort();
        return;
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(urlStr);
      } catch {
        finish(new Error(`无效的媒体地址: ${urlStr.slice(0, 120)}`));
        return;
      }
      if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
        finish(new Error(`不支持的媒体协议: ${parsedUrl.protocol}`));
        return;
      }

      const client = parsedUrl.protocol === 'https:' ? https : http;
      const reqHeaders = sanitizeHeadersForTarget(headers, parsedUrl);
      const req = client.get(parsedUrl, { headers: { ...reqHeaders, Connection: 'close' }, agent: false });
      activeReq = req;

      let inactivityTimer: NodeJS.Timeout | null = null;
      const armInactivityTimer = () => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        inactivityTimer = setTimeout(() => {
          req.destroy(new Error('媒体流连接超时（长时间无数据传输）'));
        }, timeoutMs);
        if (typeof inactivityTimer.unref === 'function') inactivityTimer.unref();
      };
      armInactivityTimer();

      req.on('error', (err) => {
        if (inactivityTimer) clearTimeout(inactivityTimer);
        if (signal?.aborted) finish(new DownloadCancelledError());
        else finish(err);
      });

      req.on('response', (res) => {
        activeRes = res;
        const statusCode = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
          res.resume();
          let nextUrl: URL;
          try {
            nextUrl = new URL(res.headers.location, parsedUrl);
          } catch {
            finish(new Error('重定向地址无效'));
            return;
          }
          req.destroy();
          doRequest(nextUrl.toString(), redirectDepth + 1);
          return;
        }

        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          finish(new Error(`HTTP 响应状态异常 (${statusCode})`));
          return;
        }

        const totalBytes = parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
        const contentType = String(res.headers['content-type'] || '').split(';')[0].trim();
        let transferredBytes = 0;
        let headerChecked = false;
        let responseEnded = false;

        const dir = path.dirname(currentDest);
        try {
          if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        } catch (e: any) {
          finish(new Error(`无法创建下载目录: ${e?.message || e}`));
          return;
        }

        // Unique tmp suffix prevents two concurrent tasks from colliding on the same .part file
        tmpPath = `${currentDest}.${process.pid}.${Date.now().toString(36)}.part`;
        const fileStream = fs.createWriteStream(tmpPath);
        activeStream = fileStream;

        res.on('data', (chunk: Buffer) => {
          transferredBytes += chunk.length;
          armInactivityTimer();
          if (!headerChecked) {
            headerChecked = true;
            try {
              assertMediaPayload(contentType, chunk, expectedKind);
            } catch (err: any) {
              fileStream.destroy();
              finish(err);
              res.destroy();
              return;
            }
          }
          if (onProgress) {
            try { onProgress(transferredBytes, totalBytes); } catch {}
          }
        });

        res.on('aborted', () => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          finish(new Error(`媒体流传输中断（已接收 ${transferredBytes}/${totalBytes || '?'} 字节）`));
        });

        res.on('error', (err) => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          finish(err);
        });

        res.on('close', () => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          // res.complete is true once the entire HTTP message body has been received;
          // Node fires 'close' on normal completion as well, often before writeStream 'finish'.
          if (!res.complete && !settled) {
            finish(new Error('连接提前关闭，文件未下载完整'));
          }
        });

        fileStream.on('error', (err) => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          finish(err);
        });

        fileStream.on('finish', () => {
          if (inactivityTimer) clearTimeout(inactivityTimer);
          fileStream.close(() => {
            if (settled) {
              cleanupTemp();
              return;
            }
            if (signal?.aborted) {
              onAbort();
              return;
            }
            if (totalBytes > 0 && transferredBytes < totalBytes) {
              finish(new Error(`下载不完整 (${transferredBytes}/${totalBytes} 字节)`));
              return;
            }
            if (transferredBytes === 0) {
              finish(new Error('服务器返回了 0 字节空文件'));
              return;
            }
            try {
              // Adjust image extension by real Content-Type when server reports one
              if (expectedKind === 'image' && contentType.startsWith('image/')) {
                const realExt = extFromContentType(contentType);
                const curExt = path.extname(currentDest).toLowerCase();
                if (realExt && curExt !== realExt) {
                  currentDest = currentDest.slice(0, currentDest.length - curExt.length) + realExt;
                }
              }
              if (fs.existsSync(currentDest)) fs.unlinkSync(currentDest);
              fs.renameSync(tmpPath, currentDest);
              finish(null, { bytesWritten: transferredBytes, contentType, finalPath: currentDest });
            } catch (err: any) {
              finish(err instanceof Error ? err : new Error(String(err)));
            }
          });
        });

        res.pipe(fileStream);
      });
    };

    doRequest(rawUrl, 0);
  });
}

export function fetchText(
  rawUrl: string,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
  timeoutMs: number = 15000,
  maxBytes: number = 10 * 1024 * 1024
): Promise<string> {
  throwIfAborted(signal);
  return new Promise<string>((resolve, reject) => {
    let settled = false;
    const finish = (err: Error | null, text?: string) => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(text!);
    };
    const onAbort = () => finish(new DownloadCancelledError());
    signal?.addEventListener('abort', onAbort, { once: true });

    const doGet = (urlStr: string, depth: number) => {
      if (settled) return;
      if (depth > 6) { finish(new Error('重定向次数过多')); return; }
      let u: URL;
      try { u = new URL(urlStr); } catch { finish(new Error(`无效的地址: ${urlStr.slice(0, 100)}`)); return; }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') { finish(new Error('不支持的协议')); return; }
      const client = u.protocol === 'https:' ? https : http;
      const req = client.get(u, { headers: { ...sanitizeHeadersForTarget(headers, u), Connection: 'close' }, agent: false }, (res) => {
        const sc = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(sc) && res.headers.location) {
          res.resume();
          req.destroy();
          try { doGet(new URL(res.headers.location, u).toString(), depth + 1); }
          catch (e: any) { finish(e instanceof Error ? e : new Error(String(e))); }
          return;
        }
        if (sc < 200 || sc >= 300) {
          res.resume();
          finish(new Error(`HTTP 响应状态异常 (${sc})`));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            res.destroy();
            finish(new Error('响应内容过大'));
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => finish(null, Buffer.concat(chunks).toString('utf-8')));
        res.on('error', (e) => finish(e));
        res.on('aborted', () => finish(new Error('响应中断')));
      });
      req.setTimeout(timeoutMs, () => req.destroy(new Error('连接超时')));
      req.on('error', (e) => finish(signal?.aborted ? new DownloadCancelledError() : e));
    };
    doGet(rawUrl, 0);
  });
}
