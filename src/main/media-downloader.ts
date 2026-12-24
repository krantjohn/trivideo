/**
 * ============================================================================
 * ⚠️ [PRIVATE-DEV LOCAL ONLY MODULE]
 * 本模块仅存在于本地 `private-dev` 分支，用于个人本地单次媒体嗅探与无水印保存。
 * 严禁包含任何批量抓取、自动轮询或后台高频爬虫逻辑，严禁推送到远程 GitHub 仓库。
 * ============================================================================
 */

import { app, BrowserWindow, shell, Session, dialog } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { spawnSync } from 'child_process';
import { PlatformManager } from './platform-manager';
import { SessionManager } from './session-manager';
import { PLATFORM_CONFIGS } from './platform-config';
import { downloadFile, fetchText, isCancelledError, throwIfAborted } from './media-http';
import { ProcessManager, cleanupStaleMediaTempFiles } from './media-process';
import {
  PlatformId,
  MediaDownloadType,
  MediaEngineType,
  SniffedMediaInfo,
  BinaryToolStatus,
  MediaDownloadTask,
  MediaDownloadRequest,
  DownloadHistoryRecord,
} from '../types';

export interface SniffedStreamRecord {
  url: string;
  kind: 'video' | 'audio' | 'image';
  contentType: string;
  contentLength: number;
  timestamp: number;
  pageUrl?: string;
  hitCount?: number;
  accumulatedBytes?: number;
  isInitialPreloadSegment?: boolean;
  isActivelyStreaming?: boolean;
}

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const PLATFORM_REFERERS: Record<PlatformId, string> = {
  douyin: 'https://www.douyin.com/',
  bilibili: 'https://www.bilibili.com/',
  xiaohongshu: 'https://www.xiaohongshu.com/',
  youtube: 'https://www.youtube.com/',
  kuaishou: 'https://www.kuaishou.com/',
};

/**
 * Filter out UI icons, avatars, emojis, sprites, and tiny decorative images.
 */
export function isUiIconOrAvatarUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return true;
  const trimmed = url.trim();
  if (!trimmed.startsWith('http://') && !trimmed.startsWith('https://') && !trimmed.startsWith('//')) {
    return true;
  }
  const lower = trimmed.toLowerCase();
  if (lower.endsWith('.svg') || lower.endsWith('.ico') || lower.includes('.svg?') || lower.includes('.ico?')) {
    return true;
  }

  const blacklistPatterns = [
    'avatar',
    '/face/',
    'bfs/face',
    'bfs/garb',
    'bfs/activity-plat',
    'bfs/sycp',
    'bfs/archive/', // Bilibili video feed cover thumbnails (not opus/album original images)
    'icon',
    'emoji',
    'emoticon',
    'favicon',
    'sprite',
    'logo',
    'badge',
    'pendant',
    'qrcode',
    'loading',
    'placeholder',
    'default_avatar',
    'user-avatar',
    'headimg',
    '100x100',
    '48x48',
    '64x64',
    '72x72',
    '80x80',
    '96x96',
    '120x120',
    'c5_100x100',
    'c5_168x168',
    '~tplv-dy-aweme-avatar',
  ];

  return blacklistPatterns.some((pat) => lower.includes(pat));
}

/**
 * Check if a video stream URL is a separated video-only DASH track (e.g. .m4s or YouTube adaptive videoplayback)
 * that cannot be saved directly as a standalone .mp4 with audio without merging.
 */
export function isSeparatedDashStream(url: string, platform: PlatformId): boolean {
  if (!url || typeof url !== 'string') return false;
  const lower = url.toLowerCase();
  if (lower.includes('.m4s')) return true;
  if (
    platform === 'youtube' &&
    lower.includes('googlevideo.com/videoplayback') &&
    (lower.includes('mime=video') || lower.includes('aitags=') || lower.includes('ump=1') || lower.includes('range='))
  ) {
    return true;
  }
  return false;
}

function stripTransientRangeQueryParams(rawUrl: string): string {
  const qIdx = rawUrl.indexOf('?');
  if (qIdx === -1) return rawUrl;
  const base = rawUrl.slice(0, qIdx);
  const hashIdx = rawUrl.indexOf('#', qIdx);
  const queryStr = hashIdx === -1 ? rawUrl.slice(qIdx + 1) : rawUrl.slice(qIdx + 1, hashIdx);
  const hashStr = hashIdx === -1 ? '' : rawUrl.slice(hashIdx);
  const kept = queryStr
    .split('&')
    .filter((kv) => kv && !/^(?:bytestart|byteend|range)=/i.test(kv));
  return (kept.length > 0 ? `${base}?${kept.join('&')}` : base) + hashStr;
}

/**
 * Transform watermarked or redirect video URLs into clean watermark-free stream URLs.
 */
export function normalizeWatermarkFreeVideoUrl(url: string, platform: PlatformId): string {
  if (!url || typeof url !== 'string') return '';
  let cleaned = url.trim();
  if (cleaned.startsWith('//')) {
    cleaned = 'https:' + cleaned;
  }

  if (platform === 'douyin') {
    // Douyin playwm -> play redirect gives watermark-free original video stream
    cleaned = cleaned.replace('/aweme/v1/playwm/', '/aweme/v1/play/');
    cleaned = cleaned.replace(/([?&])watermark=1(&|$)/i, '$1watermark=0$2');
    // Strip all transient MSE byte-range query parameters (bytestart, byteend, range)
    cleaned = stripTransientRangeQueryParams(cleaned);
  } else if (platform === 'xiaohongshu') {
    // If raw originVideoKey is passed, build direct CDN URL
    if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://')) {
      return `https://sns-video-bd.xhscdn.com/${cleaned.replace(/^\/+/, '')}`;
    }
  } else if (platform === 'kuaishou') {
    cleaned = stripTransientRangeQueryParams(cleaned);
  }

  return cleaned;
}

/**
 * Transform platform image URLs into high-resolution watermark-free original image URLs.
 */
export function normalizeHighResImageUrl(url: string, platform: PlatformId): string {
  if (!url || typeof url !== 'string') return '';
  let cleaned = url.trim();
  if (cleaned.startsWith('//')) {
    cleaned = 'https:' + cleaned;
  }

  if (platform === 'bilibili') {
    // Bilibili hdslb.com appends @518w_518h.webp or @1e_1c.avif; strip @... for lossless original
    if (cleaned.includes('hdslb.com/')) {
      cleaned = cleaned.replace(/@[0-9a-zA-Z_.,!~-]+(\.[a-zA-Z0-9]+)?$/, '');
    }
  } else if (platform === 'xiaohongshu') {
    // Xiaohongshu xhscdn.com URLs often end with !nd_dft_wlteh_webp_3 or ?imageView2/...
    // Extracting the trace key or stripping the ! / ?imageView2 suffix yields watermark-free original image
    if (cleaned.includes('xhscdn.com/')) {
      const noQuery = cleaned.split('?')[0];
      const noBang = noQuery.split('!')[0];
      // Check if it contains notes_pre_post or spectrum or 1040g key
      const matchKey = noBang.match(/((?:notes_pre_post|spectrum)\/[0-9a-zA-Z_/-]+|[0-9a-z]{20,})/);
      if (matchKey && matchKey[1]) {
        // Avoid forcing format/png conversion (which bloats file size & can fail CDN limits);
        // keep original format without watermark template, downloader falls back on failure.
        return `https://ci.xiaohongshu.com/${matchKey[1]}`;
      }
      return noBang;
    }
  } else if (platform === 'douyin') {
    // Convert Douyin watermarked image templates (~tplv-dy-water...) to original object image (~tplv-obj.image)
    if (cleaned.includes('douyinpic.com/') && cleaned.includes('~tplv-dy-water')) {
      cleaned = cleaned.replace(/~tplv-dy-water[^.?]+(\.[a-zA-Z0-9]+)?/, '~tplv-obj.image');
    }
  } else if (platform === 'kuaishou') {
    // Strip Kuaishou thumbnail resize query parameters if present
    if (cleaned.includes('yximgs.com/') || cleaned.includes('kwimgs.com/')) {
      cleaned = cleaned.replace(/\?clientCacheKey=.*$/i, '');
    }
  }

  return cleaned;
}

/**
 * Check if a passive network stream record belongs to the exact same page context (route & active modal/search query).
 * Prevents old recommendation feed streams from contaminating search results, profile/liked modals, or other videos.
 */
export function isSamePageContext(recordPageUrl: string | undefined, currentUrl: string): boolean {
  if (!recordPageUrl) return true; // Unit tests or records without pageUrl
  if (recordPageUrl === currentUrl) return true;
  try {
    const u1 = new URL(recordPageUrl);
    const u2 = new URL(currentUrl);
    if (u1.origin !== u2.origin || u1.pathname !== u2.pathname) {
      return false;
    }
    const idParams = ['modal_id', 'photoId', 'bvid', 'aid', 'p', 'v', 'noteId', 'searchKey', 'keyword', 'search_query'];
    for (const param of idParams) {
      const v1 = u1.searchParams.get(param);
      const v2 = u2.searchParams.get(param);
      if (v1 !== v2) {
        return false;
      }
    }
    return true;
  } catch {
    return recordPageUrl === currentUrl;
  }
}

/**
 * Check if a passive network stream was recorded on the same route & search query right before
 * an in-page modal (e.g. ?modal_id=...) was pushed to the URL via history.pushState.
 * Strictly rejects different origins, different pathnames (e.g. '/' vs '/search/...'), different search queries,
 * or different explicit item IDs (e.g. modal_id=111 vs modal_id=222).
 */
function isSameRouteTransitionContext(recordPageUrl: string | undefined, currentUrl: string): boolean {
  if (!recordPageUrl) return true;
  if (recordPageUrl === currentUrl) return true;
  try {
    const u1 = new URL(recordPageUrl);
    const u2 = new URL(currentUrl);
    if (u1.origin !== u2.origin || u1.pathname !== u2.pathname) {
      return false;
    }
    const queryParams = ['searchKey', 'keyword', 'search_query', 'showTab'];
    for (const qp of queryParams) {
      if ((u1.searchParams.get(qp) || '') !== (u2.searchParams.get(qp) || '')) {
        return false;
      }
    }
    const itemParams = ['modal_id', 'photoId', 'bvid', 'aid', 'p', 'v', 'noteId'];
    for (const ip of itemParams) {
      const v1 = u1.searchParams.get(ip);
      const v2 = u2.searchParams.get(ip);
      // If recordPageUrl already had an explicit item ID and it differs from currentUrl's item ID, reject!
      if (v1 && v2 && v1 !== v2) {
        return false;
      }
      // If currentUrl has no item ID while recordPageUrl had one (modal closed), reject stale modal stream!
      if (v1 && !v2) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve a canonical single-item URL for platforms where videos are played inside modals,
 * search result overlays, user profile liked tabs, or feeds (e.g. ?modal_id=..., /brilliant, /list/ml...).
 */
export function resolveCanonicalItemUrl(
  pageUrl: string,
  platform: PlatformId,
  activeMediaId?: string,
  isImagePost?: boolean
): string {
  const cleanId = (activeMediaId || '').trim();
  try {
    const parsed = new URL(pageUrl);

    if (platform === 'douyin') {
      const modalId = cleanId || parsed.searchParams.get('modal_id') || '';
      if (/^\d{10,25}$/.test(modalId)) {
        return isImagePost
          ? `https://www.douyin.com/note/${modalId}`
          : `https://www.douyin.com/video/${modalId}`;
      }
    } else if (platform === 'kuaishou') {
      const photoId =
        cleanId ||
        parsed.searchParams.get('photoId') ||
        parsed.pathname.match(/\/(?:short-video|photo)\/([0-9a-zA-Z_-]+)/)?.[1] ||
        '';
      if (photoId && /^[0-9a-zA-Z_-]{6,40}$/.test(photoId)) {
        return `https://www.kuaishou.com/short-video/${photoId}`;
      }
    } else if (platform === 'bilibili') {
      const bvid =
        cleanId ||
        parsed.searchParams.get('bvid') ||
        parsed.pathname.match(/\/video\/(BV[0-9a-zA-Z]+)/i)?.[1] ||
        '';
      if (bvid && /^BV[0-9a-zA-Z]+$/i.test(bvid)) {
        const p = parsed.searchParams.get('p');
        return p && /^\d+$/.test(p) && p !== '1'
          ? `https://www.bilibili.com/video/${bvid}?p=${p}`
          : `https://www.bilibili.com/video/${bvid}`;
      }
    } else if (platform === 'xiaohongshu') {
      const noteId =
        cleanId ||
        parsed.pathname.match(/\/(?:explore|discovery\/item|search_result)\/([0-9a-fA-F]{24})/)?.[1] ||
        '';
      if (noteId && /^[0-9a-fA-F]{24}$/.test(noteId)) {
        return `https://www.xiaohongshu.com/explore/${noteId}`;
      }
    } else if (platform === 'youtube') {
      const videoId =
        cleanId ||
        parsed.searchParams.get('v') ||
        parsed.pathname.match(/\/shorts\/([0-9a-zA-Z_-]{11})/)?.[1] ||
        '';
      if (videoId && /^[0-9a-zA-Z_-]{11}$/.test(videoId)) {
        return `https://www.youtube.com/watch?v=${videoId}`;
      }
    }
  } catch {
    // ignore URL parse errors
  }
  return pageUrl;
}

/**
 * Classify a passive network response URL + headers into video, audio, image, or null.
 */
export function classifyNetworkMediaUrl(
  url: string,
  contentType: string,
  contentLength: number,
  platform: PlatformId
): 'video' | 'audio' | 'image' | null {
  if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) return null;
  const lowerUrl = url.toLowerCase();
  const lowerType = (contentType || '').toLowerCase();

  // Ignore telemetry, logs, heartbeats, trackers, captions, or tiny segments
  if (
    lowerUrl.includes('/log/') ||
    lowerUrl.includes('tracker') ||
    lowerUrl.includes('analytics') ||
    lowerUrl.includes('heartbeat') ||
    lowerUrl.includes('.vtt') ||
    lowerUrl.includes('.srt') ||
    lowerUrl.includes('.xml') ||
    lowerUrl.includes('.js') ||
    lowerUrl.includes('.css') ||
    lowerUrl.includes('.wasm') ||
    lowerUrl.includes('.json')
  ) {
    return null;
  }

  // 1. Bilibili DASH .m4s streams (distinguish audio vs video track IDs)
  if (platform === 'bilibili' && (lowerUrl.includes('bilivideo.') || lowerUrl.includes('/upgcxcode/'))) {
    if (lowerUrl.includes('.m4s')) {
      if (
        lowerUrl.includes('30280.m4s') ||
        lowerUrl.includes('30232.m4s') ||
        lowerUrl.includes('30216.m4s') ||
        lowerUrl.includes('30250.m4s') ||
        lowerUrl.includes('30251.m4s') ||
        lowerUrl.includes('-1-302')
      ) {
        return 'audio';
      }
      return 'video';
    }
    if (lowerUrl.includes('.mp4') || lowerUrl.includes('.flv')) {
      return 'video';
    }
  }

  // 2. YouTube googlevideo playback streams (skip UMP/byte-range partial fragments)
  if (platform === 'youtube' && lowerUrl.includes('googlevideo.com/videoplayback')) {
    if (lowerUrl.includes('ump=1') || /[?&]range=\d+-\d+/i.test(lowerUrl)) {
      return null;
    }
    if (lowerUrl.includes('mime=audio') || lowerType.startsWith('audio/')) {
      return 'audio';
    }
    if (lowerUrl.includes('mime=video') || lowerType.startsWith('video/')) {
      return 'video';
    }
  }

  // 3. Direct Audio streams
  if (
    lowerType.startsWith('audio/') ||
    /\.(mp3|m4a|aac|flac|ogg|wav)(\?|$)/i.test(lowerUrl)
  ) {
    if (contentLength > 0 && contentLength < 15 * 1024) return null; // skip tiny UI sound effects
    return 'audio';
  }

  // 4. Direct Video streams (including Kuaishou kwimgs.com / kwaicdn.com / yximgs.com and Douyin CDNs)
  const isKuaishouVideoCdn =
    platform === 'kuaishou' &&
    (lowerUrl.includes('kwimgs.com') ||
      lowerUrl.includes('kwaicdn.com') ||
      (lowerUrl.includes('yximgs.com') && (lowerUrl.includes('.mp4') || lowerUrl.includes('.m3u8') || lowerUrl.includes('/upic/')))) &&
    !lowerUrl.includes('/atlas/') &&
    !lowerUrl.includes('/ufile/adsocial/') &&
    !/\.(jpg|jpeg|png|webp|avif|gif|svg|woff2?|ttf)(\?|$|!)/i.test(lowerUrl) &&
    !lowerType.startsWith('image/');

  const isDouyinVideoCdn =
    platform === 'douyin' &&
    (lowerUrl.includes('douyinvod.com') ||
      lowerUrl.includes('bytevcloudcdn.com') ||
      lowerUrl.includes('zjcdn.com') ||
      lowerUrl.includes('/aweme/v1/play') ||
      lowerUrl.includes('tos-cn-v-')) &&
    !/\.(jpg|jpeg|png|webp|avif|gif|svg)(\?|$|!)/i.test(lowerUrl) &&
    !lowerType.startsWith('image/');

  if (
    lowerType.startsWith('video/') ||
    lowerType.includes('mpegurl') ||
    /\.(mp4|flv|m3u8|webm)(\?|$)/i.test(lowerUrl) ||
    isDouyinVideoCdn ||
    isKuaishouVideoCdn ||
    lowerUrl.includes('sns-video-bd.xhscdn.com') ||
    lowerUrl.includes('sns-video-al.xhscdn.com') ||
    lowerUrl.includes('sns-video-hw.xhscdn.com') ||
    lowerUrl.includes('sns-video-qc.xhscdn.com')
  ) {
    if (contentLength > 0 && contentLength < 30 * 1024 && !lowerUrl.includes('.m3u8')) {
      return null;
    }
    return 'video';
  }

  // 5. High-res post images
  if (
    lowerType.startsWith('image/') ||
    /\.(jpg|jpeg|png|webp|avif)(\?|$|!)/i.test(lowerUrl)
  ) {
    if (isUiIconOrAvatarUrl(url)) return null;
    if (contentLength > 0 && contentLength < 25 * 1024) return null; // skip small thumbnails

    if (platform === 'xiaohongshu' && (lowerUrl.includes('xhscdn.com') || lowerUrl.includes('xiaohongshu.com'))) {
      return 'image';
    }
    if (platform === 'douyin' && lowerUrl.includes('douyinpic.com') && (lowerUrl.includes('aweme-images') || lowerUrl.includes('tos-cn-i-0813'))) {
      return 'image';
    }
    if (platform === 'kuaishou' && (lowerUrl.includes('yximgs.com') || lowerUrl.includes('kwimgs.com')) && lowerUrl.includes('atlas')) {
      return 'image';
    }
    if (platform === 'bilibili' && lowerUrl.includes('hdslb.com/bfs/') && (lowerUrl.includes('/new_dyn/') || lowerUrl.includes('/album/') || lowerUrl.includes('/opus/'))) {
      return 'image';
    }
  }

  return null;
}

/**
 * Format Electron session cookies into Netscape HTTP Cookie File format for yt-dlp.
 */
export function formatNetscapeCookieFile(
  cookies: Array<{
    domain?: string;
    hostOnly?: boolean;
    path?: string;
    secure?: boolean;
    expirationDate?: number;
    name: string;
    value: string;
  }>
): string {
  const lines = [
    '# Netscape HTTP Cookie File',
    '# Generated locally by TriVideo (private-dev) for single-item yt-dlp authentication',
    '',
  ];

  for (const c of cookies) {
    if (!c || !c.name) continue;
    const rawDomain = c.domain || '';
    if (!rawDomain) continue;
    const includeSubdomains = rawDomain.startsWith('.') ? 'TRUE' : 'FALSE';
    const domain = rawDomain.startsWith('.') ? rawDomain : `.${rawDomain}`;
    const cookiePath = c.path || '/';
    const secure = c.secure ? 'TRUE' : 'FALSE';
    const expiry = c.expirationDate ? Math.floor(c.expirationDate) : Math.floor(Date.now() / 1000) + 86400 * 30;
    const cleanValue = String(c.value ?? '').replace(/[\r\n\t]/g, '');
    lines.push(`${domain}\t${includeSubdomains}\t${cookiePath}\t${secure}\t${expiry}\t${c.name}\t${cleanValue}`);
  }

  return lines.join('\n') + '\n';
}

/**
 * Sanitize media title for safe Windows/macOS/Linux filenames.
 */
export function sanitizeFilename(name: string, maxLen: number = 80): string {
  const cleaned = (name || 'media')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s_]+|[.\s_]+$/g, '')
    .trim();
  return (cleaned || 'trivideo_media').slice(0, maxLen);
}

export class MediaDownloader {
  private mainWindow: BrowserWindow;
  private platformManager: PlatformManager;
  private sessionManager: SessionManager;
  private binDir: string;
  private downloadDir: string;
  private minManualIntervalMs: number;
  private lastManualTriggerAt: number = 0;
  private sniffedStreams: Map<PlatformId, SniffedStreamRecord[]> = new Map();
  private attachedSnifferPlatforms: Set<PlatformId> = new Set();
  private storageManager?: {
    getSettings?: () => any;
    updateSettingsDeferred?: (p: any) => any;
    updateSettings?: (p: any) => any;
    getDownloadHistory?: () => DownloadHistoryRecord[];
    upsertDownloadHistory?: (r: DownloadHistoryRecord) => void;
    removeDownloadHistoryItem?: (id: string) => boolean;
    clearDownloadHistory?: () => void;
    getDownloadHistoryRecord?: (id: string) => DownloadHistoryRecord | undefined;
  };
  private processManager: ProcessManager = new ProcessManager();
  private activeTaskControllers: Map<string, { controller: AbortController; task: MediaDownloadTask }> = new Map();
  private historyRecordIdByTask: Map<string, string> = new Map();
  private reservedOutputPaths: Set<string> = new Set();

  constructor(
    mainWindow: BrowserWindow,
    platformManager: PlatformManager,
    sessionManager: SessionManager,
    options?: {
      binDir?: string;
      downloadDir?: string;
      minManualIntervalMs?: number;
      storageManager?: MediaDownloader['storageManager'];
    }
  ) {
    this.mainWindow = mainWindow;
    this.platformManager = platformManager;
    this.sessionManager = sessionManager;
    this.storageManager = options?.storageManager;

    const userDataDir =
      (app && typeof app.getPath === 'function' && app.getPath('userData')) || path.join(os.homedir(), '.trivideo');
    const sysDownloads =
      (app && typeof app.getPath === 'function' && app.getPath('downloads')) || path.join(os.homedir(), 'Downloads');
    const savedDownloadDir = this.storageManager?.getSettings?.()?.downloadDir;

    // bin/ lives in userData (writable & persistent across installs), never process.cwd()
    this.binDir = options?.binDir || path.join(userDataDir, 'bin');
    this.downloadDir =
      options?.downloadDir ||
      (savedDownloadDir && typeof savedDownloadDir === 'string' ? savedDownloadDir : '') ||
      sysDownloads;
    this.minManualIntervalMs = options?.minManualIntervalMs ?? 300;

    this.initPassiveNetworkSniffers();
    this.cleanupStaleCookieFiles();
    cleanupStaleMediaTempFiles(os.tmpdir(), 60 * 60 * 1000);
  }

  public getDownloadDir(): string {
    return this.downloadDir;
  }

  public async setDownloadDirectory(dir: string | null): Promise<string> {
    const resolved = dir && dir.trim() ? path.resolve(dir.trim()) : '';
    const nextDir = resolved || ((app && typeof app.getPath === 'function' && app.getPath('downloads')) || this.downloadDir);
    fs.mkdirSync(nextDir, { recursive: true });
    this.downloadDir = nextDir;
    try {
      if (this.storageManager?.updateSettingsDeferred) {
        this.storageManager.updateSettingsDeferred({ downloadDir: nextDir });
      } else if (this.storageManager?.updateSettings) {
        this.storageManager.updateSettings({ downloadDir: nextDir });
      }
    } catch {}
    return this.downloadDir;
  }

  public async chooseDownloadDirectory(): Promise<string | null> {
    if (!dialog || typeof dialog.showOpenDialog !== 'function') return null;
    const res = await dialog.showOpenDialog(this.mainWindow, {
      title: '选择下载保存目录',
      defaultPath: this.downloadDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) return null;
    return await this.setDownloadDirectory(res.filePaths[0]);
  }

  private reserveOutputPath(dir: string, baseName: string, ext: string): string {
    let candidate = path.join(dir, `${baseName}${ext}`);
    let n = 2;
    while (fs.existsSync(candidate) || this.reservedOutputPaths.has(candidate.toLowerCase())) {
      candidate = path.join(dir, `${baseName} (${n})${ext}`);
      n++;
      if (n > 5000) break;
    }
    this.reservedOutputPaths.add(candidate.toLowerCase());
    return candidate;
  }

  private releaseReservedPaths(paths: string[]): void {
    for (const p of paths) this.reservedOutputPaths.delete(p.toLowerCase());
  }

  public cancelMediaDownload(taskId: string): boolean {
    const entry = this.activeTaskControllers.get(taskId);
    if (!entry) {
      return this.processManager.cancelTask(taskId);
    }
    entry.controller.abort();
    this.processManager.cancelTask(taskId);
    entry.task.status = 'cancelled';
    entry.task.statusText = '已取消下载';
    this.emitProgress(entry.task);
    return true;
  }

  public cancelAllDownloads(): void {
    for (const id of Array.from(this.activeTaskControllers.keys())) {
      this.cancelMediaDownload(id);
    }
    this.processManager.killAll();
  }

  private cleanupStaleCookieFiles(): void {
    try {
      const dir = path.join(
        (app && typeof app.getPath === 'function' && app.getPath('userData')) || os.tmpdir(),
        'temp-cookies'
      );
      if (!fs.existsSync(dir)) return;
      for (const f of fs.readdirSync(dir)) {
        if (f.startsWith('trivideo-cookies-') && f.endsWith('.txt')) {
          try { fs.unlinkSync(path.join(dir, f)); } catch {}
        }
      }
    } catch {}
  }

  private initPassiveNetworkSniffers(): void {
    const platforms = Object.keys(PLATFORM_CONFIGS) as PlatformId[];
    for (const p of platforms) {
      this.sniffedStreams.set(p, []);
    }

    const sessionMgrAny = this.sessionManager as any;
    if (
      sessionMgrAny &&
      typeof sessionMgrAny.onSessionCreated === 'function' &&
      typeof sessionMgrAny.getInitializedSessions === 'function'
    ) {
      for (const [p, ses] of sessionMgrAny.getInitializedSessions() as Array<[PlatformId, Session]>) {
        if (!this.attachedSnifferPlatforms.has(p)) {
          this.attachedSnifferPlatforms.add(p);
          this.attachSessionSniffer(p, ses);
        }
      }
      sessionMgrAny.onSessionCreated((p: PlatformId, ses: Session) => {
        if (!this.attachedSnifferPlatforms.has(p)) {
          this.attachedSnifferPlatforms.add(p);
          this.attachSessionSniffer(p, ses);
        }
      });
      return;
    }

    for (const p of platforms) {
      try {
        const ses = this.sessionManager.getSession(p);
        if (!this.attachedSnifferPlatforms.has(p)) {
          this.attachedSnifferPlatforms.add(p);
          this.attachSessionSniffer(p, ses);
        }
      } catch {
        // Ignore if session is mocked in unit tests
      }
    }
  }

  public attachSessionSniffer(platform: PlatformId, ses: Session): void {
    if (!ses || !ses.webRequest || typeof ses.webRequest.onResponseStarted !== 'function') {
      return;
    }

    const SKIP_RESOURCE_TYPES = new Set([
      'stylesheet',
      'script',
      'font',
      'ping',
      'cspReport',
      'subFrame',
      'websocket',
    ]);

    const onResponse = (details: Electron.OnResponseStartedListenerDetails) => {
      try {
        if (details.resourceType && SKIP_RESOURCE_TYPES.has(details.resourceType)) {
          return;
        }
        if (typeof details.statusCode === 'number' && details.statusCode >= 400) {
          return;
        }
        const url = details.url;
        if (!url || (!url.startsWith('http://') && !url.startsWith('https://'))) {
          return;
        }
        if (
          url.includes('data.bilibili.com/') ||
          url.includes('cm.bilibili.com/') ||
          url.includes('mon.zijieapi.com/') ||
          url.includes('mcs.zijieapi.com/')
        ) {
          return;
        }
        const headers = details.responseHeaders || {};
        const ctRaw = headers['content-type'] || headers['Content-Type'] || [];
        const clRaw = headers['content-length'] || headers['Content-Length'] || [];
        const crRaw = headers['content-range'] || headers['Content-Range'] || [];
        const contentType = Array.isArray(ctRaw) ? ctRaw[0] || '' : String(ctRaw || '');
        const contentLength = parseInt(Array.isArray(clRaw) ? clRaw[0] || '0' : String(clRaw || '0'), 10) || 0;
        const contentRange = Array.isArray(crRaw) ? crRaw[0] || '' : String(crRaw || '');

        // Parse Content-Range first so small range probes (e.g. MP4 moov atom or playback chunk)
        // use the total resource size for classification rather than getting dropped as < 30KB.
        let isInitialPreloadSegment = false;
        let isActivelyStreaming = false;
        let totalResourceBytes = 0;
        let chunkBytes = contentLength;

        const crMatch = contentRange.match(/bytes\s+(\d+)-(\d+)\/(\d+|\*)/i);
        if (crMatch) {
          const startByte = parseInt(crMatch[1], 10) || 0;
          const endByte = parseInt(crMatch[2], 10) || 0;
          totalResourceBytes = crMatch[3] !== '*' ? parseInt(crMatch[3], 10) || 0 : 0;
          chunkBytes = Math.max(0, endByte - startByte + 1);

          if (startByte > 0) {
            // Distinguish a tiny MP4 moov tail probe (at the very end of the file) from genuine sequential playback
            const isTinyTailMoovProbe =
              totalResourceBytes > 512 * 1024 &&
              startByte >= totalResourceBytes - 256 * 1024 &&
              chunkBytes <= 256 * 1024;
            if (isTinyTailMoovProbe) {
              isInitialPreloadSegment = true;
            } else {
              isActivelyStreaming = true;
            }
          } else if (
            (totalResourceBytes > 0 && chunkBytes < totalResourceBytes * 0.90 && chunkBytes <= 2.5 * 1024 * 1024) ||
            (totalResourceBytes === 0 && chunkBytes > 0 && chunkBytes <= 1.6 * 1024 * 1024)
          ) {
            // Initial range (0-xxx) of a larger video -> preloader fetching header of next/next-next video
            isInitialPreloadSegment = true;
          }
        } else if (/[?&](?:bytestart|range)=0(?:[-&]|$)/i.test(url)) {
          if (contentLength === 0 || contentLength <= 2.0 * 1024 * 1024) {
            isInitialPreloadSegment = true;
          }
        } else if (/[?&](?:bytestart|range)=[1-9]\d*/i.test(url)) {
          isActivelyStreaming = true;
        }

        const effectiveSizeForClassify = Math.max(contentLength, totalResourceBytes);
        const kind = classifyNetworkMediaUrl(url, contentType, effectiveSizeForClassify, platform);
        if (!kind) return;

        let currentPageUrl: string | undefined;
        try {
          const view = this.platformManager?.getPlatformView(platform);
          if (view && !view.webContents.isDestroyed()) {
            currentPageUrl = view.webContents.getURL() || undefined;
          }
        } catch {
          // ignore
        }

        this.recordSniffedStream(platform, {
          url: kind === 'video' ? normalizeWatermarkFreeVideoUrl(url, platform) : kind === 'image' ? normalizeHighResImageUrl(url, platform) : url,
          kind,
          contentType,
          contentLength: chunkBytes || contentLength,
          timestamp: Date.now(),
          pageUrl: currentPageUrl,
          isInitialPreloadSegment,
          isActivelyStreaming,
        });
      } catch {
        // Passive listener must never throw
      }
    };

    if (ses.webRequest.onResponseStarted.length === 1) {
      (ses.webRequest as any).onResponseStarted(onResponse);
    } else {
      ses.webRequest.onResponseStarted({ urls: ['http://*/*', 'https://*/*'] }, onResponse);
    }
  }

  public recordSniffedStream(platform: PlatformId, record: SniffedStreamRecord): void {
    let list = this.sniffedStreams.get(platform);
    if (!list) {
      list = [];
      this.sniffedStreams.set(platform, list);
    }
    const baseKey = record.url.split('?')[0];
    const existingIdx = list.findIndex((item) => item.url === record.url || item.url.split('?')[0] === baseKey);
    if (existingIdx !== -1) {
      const prev = list[existingIdx];
      const nextHitCount = (prev.hitCount || 1) + 1;
      const prevAccum = prev.accumulatedBytes ?? prev.contentLength ?? 0;
      const nextAccum = prevAccum + (record.contentLength || 0);
      record.hitCount = nextHitCount;
      record.accumulatedBytes = nextAccum;

      // Promote to actively streaming when:
      // - was already actively streaming, OR
      // - current request is a non-zero playback range (record.isActivelyStreaming), OR
      // - neither prev nor current was flagged as an initial preload segment, OR
      // - cumulative bytes exceed preload budget (> 1.25 MB) or 3+ segments fetched
      if (
        prev.isActivelyStreaming ||
        record.isActivelyStreaming ||
        (!prev.isInitialPreloadSegment && !record.isInitialPreloadSegment) ||
        nextAccum > 1.25 * 1024 * 1024 ||
        nextHitCount >= 3
      ) {
        record.isActivelyStreaming = true;
        record.isInitialPreloadSegment = false;
      } else {
        record.isInitialPreloadSegment = true;
        record.isActivelyStreaming = false;
      }
      list.splice(existingIdx, 1);
    } else {
      record.hitCount = record.hitCount || 1;
      record.accumulatedBytes = record.accumulatedBytes ?? record.contentLength ?? 0;
    }
    list.unshift(record);
    // Keep bounded ring buffer of 40 items max
    if (list.length > 40) {
      list.length = 40;
    }
  }

  public getSniffedStreams(platform: PlatformId): SniffedStreamRecord[] {
    return [...(this.sniffedStreams.get(platform) || [])];
  }

  private isValidExecutableFile(filePath: string): boolean {
    try {
      if (!fs.existsSync(filePath)) return false;
      const stat = fs.statSync(filePath);
      return stat.isFile() && stat.size >= 50 * 1024; // reject 0-byte / truncated stub binaries
    } catch {
      return false;
    }
  }

  /**
   * Locate executable in local bin/ directory first, then system PATH.
   */
  private findExecutable(baseName: 'yt-dlp' | 'ffmpeg'): string | null {
    const isWin = process.platform === 'win32';
    const exeName = isWin ? `${baseName}.exe` : baseName;

    // 1. Check local project bin/ directory
    const localBinPath = path.join(this.binDir, exeName);
    if (this.isValidExecutableFile(localBinPath)) {
      return localBinPath;
    }

    // 2. Check userData/bin if different
    try {
      if (app && typeof app.getPath === 'function') {
        const userDataBin = path.join(app.getPath('userData'), 'bin', exeName);
        if (this.isValidExecutableFile(userDataBin)) {
          return userDataBin;
        }
      }
    } catch {
      // ignore
    }

    // 3. Check system PATH using where / which
    try {
      const cmd = isWin ? 'where' : 'which';
      const res = spawnSync(cmd, [exeName], { encoding: 'utf-8', timeout: 2500, windowsHide: true });
      if (res.status === 0 && res.stdout) {
        const firstLine = res.stdout.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
        if (firstLine && this.isValidExecutableFile(firstLine)) {
          return firstLine;
        }
      }
    } catch {
      // ignore
    }

    return null;
  }

  public getBinaryStatus(): BinaryToolStatus {
    const ytdlpPath = this.findExecutable('yt-dlp');
    const ffmpegPath = this.findExecutable('ffmpeg');
    return {
      ytdlpAvailable: Boolean(ytdlpPath),
      ytdlpPath,
      ffmpegAvailable: Boolean(ffmpegPath),
      ffmpegPath,
      binDir: this.binDir,
      downloadDir: this.downloadDir,
    };
  }

  /**
   * Ensure local bin/ directory exists, write instructions, and auto-download yt-dlp if missing.
   */
  private static readonly FFMPEG_WIN_URLS = [
    'https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    'https://mirror.ghproxy.com/https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
    'https://ghproxy.net/https://github.com/BtbN/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl.zip',
  ];

  public async installBinaries(): Promise<{ success: boolean; message: string; status: BinaryToolStatus }> {
    const messages: string[] = [];
    try {
      fs.mkdirSync(this.binDir, { recursive: true });
      const readmePath = path.join(this.binDir, 'README.txt');
      if (!fs.existsSync(readmePath)) {
        fs.writeFileSync(
          readmePath,
          [
            '同画 (TongHua) 本地媒体解析工具目录',
            '====================================',
            '此目录用于存放 yt-dlp 与 FFmpeg 命令行工具（自动下载或手动放入均可）。',
            '1. yt-dlp.exe  (https://github.com/yt-dlp/yt-dlp/releases)',
            '2. ffmpeg.exe  (https://github.com/BtbN/FFmpeg-Builds/releases)',
          ].join('\r\n'),
          'utf-8'
        );
      }

      let current = this.getBinaryStatus();
      if (!current.ytdlpAvailable) {
        const exeName = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
        const target = path.join(this.binDir, exeName);
        const urls = [
          'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
          'https://ghproxy.net/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
          'https://mirror.ghproxy.com/https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe',
        ];
        const ok = await this.downloadBinaryAtomically(urls, target);
        if (ok) {
          if (process.platform !== 'win32') {
            try { fs.chmodSync(target, 0o755); } catch {}
          }
          // Verify the downloaded binary actually runs
          const ver = spawnSync(target, ['--version'], { timeout: 15000, windowsHide: true, encoding: 'utf-8' });
          if (ver.status === 0 && (ver.stdout || '').trim().length > 0) {
            messages.push('yt-dlp 安装成功');
          } else {
            try { fs.unlinkSync(target); } catch {}
            messages.push('yt-dlp 校验运行失败，已清理损坏文件');
          }
        } else {
          messages.push('yt-dlp 自动下载失败（网络受限），可手动放入 bin 目录');
        }
      }

      current = this.getBinaryStatus();
      if (!current.ffmpegAvailable && process.platform === 'win32') {
        // Download full ffmpeg release zip and extract ffmpeg.exe via Windows built-in tar.exe (Windows 10+ bsdtar supports zip)
        const zipPath = path.join(this.binDir, `ffmpeg-dl-${Date.now()}.zip.part`);
        let zipOk = false;
        for (const u of MediaDownloader.FFMPEG_WIN_URLS) {
          try {
            await downloadFile(u, zipPath, {
              headers: { 'User-Agent': DEFAULT_USER_AGENT },
              expectedKind: 'binary',
              timeoutMs: 30000,
            });
            // Atomic rename .part -> zip since downloadFile appends .part to target
            zipOk = fs.existsSync(zipPath) && fs.statSync(zipPath).size > 1024 * 1024;
            if (zipOk) break;
          } catch {}
        }
        if (zipOk) {
          const zipFinal = zipPath.slice(0, -'.part'.length);
          try { if (fs.existsSync(zipFinal)) fs.unlinkSync(zipFinal); fs.renameSync(zipPath, zipFinal); } catch {}
          const extractDir = path.join(this.binDir, 'ffmpeg-extract-' + Date.now());
          fs.mkdirSync(extractDir, { recursive: true });
          const tarExe = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
          const tarCmd = fs.existsSync(tarExe) ? tarExe : 'tar';
          const res = spawnSync(tarCmd, ['-xf', zipFinal, '-C', extractDir, '--wildcards', '*/bin/ffmpeg.exe'], {
            timeout: 120000,
            windowsHide: true,
            encoding: 'utf-8',
          });
          let found = '';
          try {
            for (const top of fs.readdirSync(extractDir)) {
              const p1 = path.join(extractDir, top, 'bin', 'ffmpeg.exe');
              if (fs.existsSync(p1)) { found = p1; break; }
            }
          } catch {}
          if (found) {
            try {
              fs.copyFileSync(found, path.join(this.binDir, 'ffmpeg.exe'));
              messages.push('FFmpeg 安装成功');
            } catch (e: any) {
              messages.push('FFmpeg 复制到 bin 目录失败: ' + (e?.message || e));
            }
          } else if (res.status !== 0) {
            messages.push('FFmpeg 压缩包解压失败');
          }
          try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch {}
          try { fs.unlinkSync(zipFinal); } catch {}
        } else {
          try { fs.unlinkSync(zipPath); } catch {}
          messages.push('FFmpeg 自动下载失败（可手动下载 ffmpeg.exe 放入 bin 目录）');
        }
      }

      const updatedStatus = this.getBinaryStatus();
      if (updatedStatus.ytdlpAvailable && updatedStatus.ffmpegAvailable) {
        return { success: true, message: 'yt-dlp 与 FFmpeg 均已就绪', status: updatedStatus };
      }
      if (messages.length === 0) {
        if (updatedStatus.ytdlpAvailable && !updatedStatus.ffmpegAvailable) {
          return {
            success: true,
            message: 'yt-dlp 已就绪；FFmpeg 未安装（分离音轨合成需手动放入 ffmpeg.exe）',
            status: updatedStatus,
          };
        }
        return {
          success: false,
          message: '组件未完全就绪，请检查网络后重试或手动放入 bin 目录',
          status: updatedStatus,
        };
      }
      return {
        success: updatedStatus.ytdlpAvailable && updatedStatus.ffmpegAvailable,
        message: messages.join('；'),
        status: updatedStatus,
      };
    } catch (err: any) {
      return {
        success: false,
        message: `配置失败 (${err?.message || '未知错误'})，请手动将 yt-dlp.exe 与 ffmpeg.exe 放入 bin/ 目录`,
        status: this.getBinaryStatus(),
      };
    }
  }

  private async downloadBinaryAtomically(urls: string[], targetPath: string): Promise<boolean> {
    const tmp = targetPath + '.install.part';
    for (const u of urls) {
      try {
        await downloadFile(u, tmp, {
          headers: { 'User-Agent': DEFAULT_USER_AGENT },
          expectedKind: 'binary',
          timeoutMs: 45000,
        });
        const realTmp = tmp.endsWith('.part') ? tmp.slice(0, -'.part'.length) : tmp;
        // downloadFile writes to `${dest}.xxx.part` and renames to `dest`, so tmp itself is the finished file
        const finishedPath = fs.existsSync(tmp) ? tmp : realTmp;
        if (fs.existsSync(finishedPath) && fs.statSync(finishedPath).size >= 50 * 1024) {
          if (fs.existsSync(targetPath)) fs.unlinkSync(targetPath);
          fs.renameSync(finishedPath, targetPath);
          return true;
        }
      } catch {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch {}
      }
    }
    return false;
  }

  /**
   * Single-item manual sniff of the currently focused (or specified) pane.
   */
  public async sniffCurrentMedia(paneId?: string): Promise<SniffedMediaInfo> {
    const resolved = this.platformManager.resolveTargetPane(paneId);
    const { platform, paneLabel, view } = resolved;
    const config = PLATFORM_CONFIGS[platform];

    const passiveList = this.getSniffedStreams(platform);

    if (!view || view.webContents.isDestroyed()) {
      const latestPassiveVideo = passiveList.find((r) => r.kind === 'video' && !r.isInitialPreloadSegment)?.url ||
        passiveList.find((r) => r.kind === 'video')?.url;
      const latestPassiveAudio = passiveList.find((r) => r.kind === 'audio')?.url;
      const passiveImages = passiveList.filter((r) => r.kind === 'image').map((r) => r.url);
      return {
        platform,
        paneId: resolved.paneId,
        paneLabel,
        pageUrl: config.homeUrl,
        title: `${config.name} - 当前作品`,
        hasVideo: Boolean(latestPassiveVideo),
        hasAudio: Boolean(latestPassiveAudio || latestPassiveVideo),
        hasImages: passiveImages.length > 0,
        isImagePost: passiveImages.length > 0 && !latestPassiveVideo,
        videoUrl: latestPassiveVideo,
        audioUrl: latestPassiveAudio,
        imageUrls: passiveImages,
        qualityLabel: latestPassiveVideo ? '已捕获媒体流' : '待播放嗅探',
        engineRecommended: platform === 'youtube' ? 'engine-b' : 'engine-a',
        sniffTimestamp: Date.now(),
      };
    }

    const wc = view.webContents;
    const rawPageUrl = wc.getURL() || config.homeUrl;
    const pageTitle = wc.getTitle() || config.name;

    let domInfo: {
      title?: string;
      author?: string;
      coverUrl?: string;
      duration?: string;
      videoUrl?: string;
      audioUrl?: string;
      imageUrls?: string[];
      isImagePost?: boolean;
      qualityLabel?: string;
      canonicalUrl?: string;
      activeMediaId?: string;
      activeMediaHints?: string[];
      inactiveVideoUrls?: string[];
    } = {};

    try {
      const execPromise = Promise.resolve(wc.executeJavaScript(this.buildDomExtractionScript(platform)));
      const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 3000));
      domInfo = (await Promise.race([execPromise, timeoutPromise])) || {};
    } catch {
      domInfo = {};
    }

    // Build set of offscreen/preloaded next/next-next video URLs to exclude from passive network streams
    const stripQuery = (u: string) => (u || '').split('?')[0];
    const inactiveNormalizedSet = new Set<string>();
    const inactiveBaseSet = new Set<string>();
    for (const rawInactive of domInfo.inactiveVideoUrls || []) {
      const norm = normalizeWatermarkFreeVideoUrl(rawInactive, platform);
      if (norm) {
        inactiveNormalizedSet.add(norm);
        inactiveBaseSet.add(stripQuery(norm));
      }
    }

    const isAllowedPassiveRecord = (r: SniffedStreamRecord): boolean => {
      if (r.kind === 'video') {
        if (inactiveNormalizedSet.has(r.url) || inactiveBaseSet.has(stripQuery(r.url))) {
          return false;
        }
      }
      return true;
    };

    // Tier 1: Exact page context match (identical origin, pathname, and modal_id/photoId/search params)
    const exactMatchedPassive = passiveList.filter(
      (r) => isSamePageContext(r.pageUrl, rawPageUrl) && isAllowedPassiveRecord(r)
    );

    // Tier 2: Same-route transition match (e.g. stream started on /search/cat or /user/self?showTab=like
    // just milliseconds before history.pushState added ?modal_id=... to rawPageUrl).
    // Strictly rejects '/' recommendation feed streams and streams from a different explicit modal_id!
    const nowMs = Date.now();
    const sameRoutePassive = passiveList.filter(
      (r) =>
        isSameRouteTransitionContext(r.pageUrl, rawPageUrl) &&
        nowMs - (r.timestamp || 0) <= 45000 &&
        isAllowedPassiveRecord(r)
    );

    const pageMatchedPassive = exactMatchedPassive.length > 0 ? exactMatchedPassive : sameRoutePassive;
    const passiveVideos = pageMatchedPassive.filter((r) => r.kind === 'video');
    const hints = (domInfo.activeMediaHints || []).filter((h) => h && h.length >= 6);

    // 1. Prefer passive stream matching active media hints (e.g. photoId, awemeId, video_id, uri hash) across same-route streams
    // 2. Next prefer actively streaming / full responses over single initial preload segments (0-xxx byte range)
    // 3. Finally fall back to first matched video on the current page context
    const hintedPassiveVideo =
      hints.length > 0
        ? sameRoutePassive.find((r) => r.kind === 'video' && hints.some((h) => r.url.includes(h)))?.url
        : undefined;
    const activeNonPreloadVideo =
      passiveVideos.find((r) => r.isActivelyStreaming && !r.isInitialPreloadSegment)?.url ||
      passiveVideos.find((r) => !r.isInitialPreloadSegment)?.url;
    const latestPassiveVideo = hintedPassiveVideo || activeNonPreloadVideo || passiveVideos[0]?.url;

    const latestPassiveAudio = pageMatchedPassive.find((r) => r.kind === 'audio')?.url;
    const passiveImages = pageMatchedPassive.filter((r) => r.kind === 'image').map((r) => r.url);

    // If current DOM explicitly identifies an image post without video, do not attach passive video URLs
    const rawVideoUrl = domInfo.videoUrl || (domInfo.isImagePost ? '' : latestPassiveVideo || '');
    const videoUrl = rawVideoUrl ? normalizeWatermarkFreeVideoUrl(rawVideoUrl, platform) : undefined;
    const audioUrl = domInfo.audioUrl || (domInfo.isImagePost ? undefined : latestPassiveAudio) || undefined;

    // Only trust passive network images when we are NOT viewing a normal video post
    // (background/preloaded feed cover images otherwise pollute imageUrls and falsely trigger "image post" highlight).
    const isExplicitImagePost = Boolean(domInfo.isImagePost);
    const usePassiveImagesOnly = !videoUrl || isExplicitImagePost;
    const rawCandidateImages =
      domInfo.imageUrls && domInfo.imageUrls.length > 0
        ? domInfo.imageUrls
        : usePassiveImagesOnly
        ? passiveImages
        : [];
    const combinedImages: string[] = [];
    const seenImages = new Set<string>();
    for (const rawImg of rawCandidateImages) {
      if (!rawImg || isUiIconOrAvatarUrl(rawImg)) continue;
      const normalized = normalizeHighResImageUrl(rawImg, platform);
      if (normalized && !seenImages.has(normalized)) {
        seenImages.add(normalized);
        combinedImages.push(normalized);
      }
    }

    const isImagePost = Boolean(
      isExplicitImagePost ||
      (combinedImages.length > 0 && !videoUrl && ['xiaohongshu', 'douyin', 'kuaishou', 'bilibili'].includes(platform))
    );

    const effectivePageUrl =
      domInfo.canonicalUrl ||
      resolveCanonicalItemUrl(rawPageUrl, platform, domInfo.activeMediaId, isImagePost);

    const hasVideo = Boolean(videoUrl) || (!isImagePost && ['bilibili', 'youtube', 'douyin', 'kuaishou', 'xiaohongshu'].includes(platform));
    const hasAudio = Boolean(audioUrl || videoUrl || hasVideo);
    const hasImages = combinedImages.length > 0 || Boolean(domInfo.coverUrl);

    let engineRecommended: MediaEngineType = 'engine-a';
    if (platform === 'youtube' && (!videoUrl || isSeparatedDashStream(videoUrl, 'youtube'))) {
      engineRecommended = 'engine-b';
    } else if (platform === 'bilibili' && !videoUrl && !isImagePost) {
      engineRecommended = 'engine-b';
    }

    const cleanTitle = (domInfo.title || pageTitle || `${config.name}作品`)
      .replace(/\s*[-_|]\s*(哔哩哔哩|bilibili|抖音搜索|抖音|小红书|YouTube|快手).*$/i, '')
      .replace(/^(快手\s*[-_|]\s*)?精彩推荐$/i, '')
      .trim() || (domInfo.author ? `${domInfo.author}的${config.name}作品` : `${config.name}作品`);

    return {
      platform,
      paneId: resolved.paneId,
      paneLabel,
      pageUrl: effectivePageUrl,
      title: cleanTitle,
      author: domInfo.author || undefined,
      coverUrl: domInfo.coverUrl ? normalizeHighResImageUrl(domInfo.coverUrl, platform) : undefined,
      duration: domInfo.duration || undefined,
      hasVideo,
      hasAudio,
      hasImages,
      isImagePost,
      videoUrl,
      audioUrl,
      imageUrls: combinedImages,
      qualityLabel:
        domInfo.qualityLabel ||
        (isImagePost
          ? `已识别 ${combinedImages.length} 张高清无水印原图`
          : videoUrl
          ? '已嗅探到真实无水印媒体流 (引擎 A)'
          : '支持本地 yt-dlp + FFmpeg 解析 (引擎 B)'),
      engineRecommended,
      sniffTimestamp: Date.now(),
    };
  }

  /**
   * Build the single-execution read-only DOM & state script for Engine A.
   * Deeply inspects:
   * - Active visible & uncovered <video> element (filtering out offscreen preloaded next/next-next slides & background feeds covered by search/profile modals)
   * - React Fiber (__reactFiber$*, __reactProps$*) on Douyin (recommend, search results, search modal, profile posts/liked/favorites)
   * - Vue 2/3 (__vue__, __vueParentComponent) & Apollo GraphQL (__APOLLO_STATE__) on Kuaishou (including unlogged-in 精彩推荐 /brilliant, search, profile/liked)
   * - Vue 3 & __INITIAL_STATE__.note.noteDetailMap on Xiaohongshu (explore, search modal, profile/liked modal)
   * - Live Bilibili playurl / view API on Bilibili (handling SPA navigation and Favorites/Liked playlists /list/...)
   */
  private buildDomExtractionScript(platform: PlatformId): string {
    return `
      (async () => {
        try {
          const platform = ${JSON.stringify(platform)};
          const result = {
            title: document.title || '',
            author: '',
            coverUrl: '',
            duration: '',
            videoUrl: '',
            audioUrl: '',
            imageUrls: [],
            isImagePost: false,
            qualityLabel: '',
            canonicalUrl: '',
            activeMediaId: '',
            activeMediaHints: [],
            inactiveVideoUrls: [],
          };

          const toHttpUrl = (u) => {
            if (!u || typeof u !== 'string') return '';
            const s = u.trim();
            if (s.startsWith('https://') || s.startsWith('http://')) return s;
            if (s.startsWith('//')) return 'https:' + s;
            return '';
          };

          const addInactiveUrl = (u) => {
            const clean = toHttpUrl(u);
            if (clean && !result.inactiveVideoUrls.includes(clean)) {
              result.inactiveVideoUrls.push(clean);
            }
          };

          const addMediaHint = (h) => {
            if (h && typeof h === 'string' && h.trim().length >= 6 && !result.activeMediaHints.includes(h.trim())) {
              result.activeMediaHints.push(h.trim());
            }
          };

          const extractUrlFileKey = (u) => {
            if (!u || typeof u !== 'string') return '';
            try {
              const noQuery = u.split('?')[0];
              const parts = noQuery.split('/').filter(Boolean);
              const last = parts[parts.length - 1] || '';
              const stem = last.replace(/\\.[a-zA-Z0-9]+$/, '').replace(/_[a-zA-Z0-9]{1,3}$/, '');
              return stem.length >= 8 ? stem : '';
            } catch {
              return '';
            }
          };

          // Generic metadata (avoid generic Kuaishou '精彩推荐' polluting title)
          const isGenericPageTitle = (t) => {
            if (!t || typeof t !== 'string') return true;
            const cleaned = t
              .replace(/\\s*[-_|]\\s*(哔哩哔哩|bilibili|抖音搜索|抖音|小红书|YouTube|快手).*$/i, '')
              .replace(/^(快手|抖音|小红书)\\s*[-_|]?\\s*/i, '')
              .trim();
            return !cleaned || /^(精彩推荐|发现|首页|推荐|热门|短视频|搜索|抖音|快手|小红书|哔哩哔哩)$/i.test(cleaned);
          };

          const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
          if (ogTitle && !isGenericPageTitle(ogTitle)) {
            result.title = ogTitle;
          } else if (isGenericPageTitle(result.title)) {
            result.title = '';
          }
          const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
          if (ogImg) result.coverUrl = ogImg;

          const getDirectHttpSrc = (v) => {
            if (!v) return '';
            const sources = typeof v.querySelectorAll === 'function'
              ? Array.from(v.querySelectorAll('source'))
                  .map(s => toHttpUrl(s.src || (typeof s.getAttribute === 'function' ? s.getAttribute('src') : '') || ''))
                  .filter(Boolean)
              : [];
            if (sources.length > 0) {
              // Prefer Douyin play / douyinvod or Kuaishou kwimgs/kwaicdn URLs
              const preferred = sources.find(s =>
                s.includes('douyinvod.com') ||
                s.includes('/aweme/v1/play') ||
                s.includes('kwimgs.com') ||
                s.includes('kwaicdn.com') ||
                s.includes('xhscdn.com')
              );
              return preferred || sources[sources.length - 1];
            }
            const cur = toHttpUrl(v.currentSrc || '');
            if (cur) return cur;
            const rawSrc = toHttpUrl(v.src || (typeof v.getAttribute === 'function' ? v.getAttribute('src') : '') || '');
            return rawSrc;
          };

          const isElementVisible = (el) => {
            if (!el || typeof el.getBoundingClientRect !== 'function') return false;
            const rect = el.getBoundingClientRect();
            if (rect.width < 50 || rect.height < 50) return false;
            if (typeof window.getComputedStyle !== 'function') return true;
            let cur = el;
            let depth = 0;
            while (cur && cur !== document.body && cur !== document.documentElement && depth < 15) {
              try {
                const style = window.getComputedStyle(cur);
                if (
                  style.display === 'none' ||
                  style.visibility === 'hidden' ||
                  parseFloat(style.opacity || '1') < 0.05
                ) {
                  return false;
                }
              } catch {}
              cur = cur.parentElement;
              depth++;
            }
            return true;
          };

          // Resolve the outer slide/card/modal root for a <video> without getting trapped by inner player wrappers
          // like [data-e2e="video-player-container"] or .xgplayer when an outer slide/card exists.
          const resolveSingleVideoRoot = (videoEl, outerSelectors) => {
            if (!videoEl) return null;
            if (typeof videoEl.closest === 'function' && Array.isArray(outerSelectors)) {
              for (const sel of outerSelectors) {
                const matched = videoEl.closest(sel);
                if (matched) return matched;
              }
            }
            let bestAncestor = null;
            let p = videoEl.parentElement;
            let d = 0;
            while (p && p !== document.body && p !== document.documentElement && d < 10) {
              if (typeof p.querySelectorAll === 'function') {
                const vCount = p.querySelectorAll('video').length;
                if (vCount > 1) break;
                bestAncestor = p;
              }
              p = p.parentElement;
              d++;
            }
            return bestAncestor || videoEl.parentElement;
          };

          // URL-level active media IDs (e.g. ?modal_id=... on Douyin search/liked, ?photoId=... on Kuaishou, ?bvid=... on Bilibili, /shorts/... on YouTube)
          let urlTargetId = '';
          try {
            const sp = new URLSearchParams(location.search || '');
            urlTargetId =
              sp.get('modal_id') ||
              sp.get('photoId') ||
              sp.get('bvid') ||
              sp.get('v') ||
              location.pathname.match(/\\/(?:video|note|short-video|photo|explore|shorts)\\/([0-9a-zA-Z_-]{6,32})/)?.[1] ||
              location.pathname.match(/\\/discovery\\/item\\/([0-9a-zA-Z_-]{6,32})/)?.[1] ||
              '';
          } catch {}
          if (urlTargetId) {
            result.activeMediaId = urlTargetId;
            addMediaHint(urlTargetId);
          }

          // Helper to find the active / visible / uncovered <video> element and collect offscreen preloaded videos
          const findBestVideoElement = () => {
            const videos = Array.from(document.querySelectorAll('video'));
            if (videos.length === 0) return null;

            const vw = window.innerWidth || 0;
            const vh = window.innerHeight || 0;
            const hasViewport = vw > 100 && vh > 100;
            const pathLower = (location.pathname || '').toLowerCase();
            const isSearchRoute = pathLower.startsWith('/search');
            const isUserRoute = pathLower.startsWith('/user') || pathLower.startsWith('/profile');

            const candidates = [];

            for (const v of videos) {
              const vDirectSrc = getDirectHttpSrc(v);
              if (!isElementVisible(v)) {
                if (vDirectSrc) addInactiveUrl(vDirectSrc);
                continue;
              }

              // Skip explicitly inactive swiper slides (next/prev preloaded slides)
              if (v.closest && v.closest('.swiper-slide-next, .swiper-slide-prev')) {
                if (vDirectSrc) addInactiveUrl(vDirectSrc);
                continue;
              }

              // On Douyin vertical feeds, if inside a feed-video slide that is NOT feed-active-video while a sibling feed-active-video exists
              if (platform === 'douyin' && v.closest) {
                const feedSlide = v.closest('[data-e2e="feed-video"]');
                const activeSlide = v.closest('[data-e2e="feed-active-video"]');
                if (feedSlide && !activeSlide && feedSlide.parentElement?.querySelector('[data-e2e="feed-active-video"]')) {
                  if (vDirectSrc) addInactiveUrl(vDirectSrc);
                  continue;
                }
              }

              const rect = v.getBoundingClientRect();
              let visRatio = 1;
              let visArea = rect.width * rect.height;

              if (hasViewport) {
                const visLeft = Math.max(0, rect.left);
                const visRight = Math.min(vw, rect.right);
                const visTop = Math.max(0, rect.top);
                const visBottom = Math.min(vh, rect.bottom);
                const visW = Math.max(0, visRight - visLeft);
                const visH = Math.max(0, visBottom - visTop);
                visArea = visW * visH;
                visRatio = visArea / Math.max(1, rect.width * rect.height);

                // Disqualify offscreen preloaded next/previous videos (< 30% visible in viewport)
                if (visRatio < 0.30 || visW < 60 || visH < 60) {
                  if (vDirectSrc) addInactiveUrl(vDirectSrc);
                  continue;
                }
              }

              // Resolve outer slide/card/modal container first so sibling pause icons or caption overlays inside the slide
              // do not falsely mark the active video as covered when elementFromPoint hits them.
              const slideContainer = resolveSingleVideoRoot(v, [
                '[data-e2e="detail-video"]',
                '.modal-video-container',
                '[data-e2e="feed-active-video"]',
                '[data-e2e="search-card-video"]',
                '#noteContainer',
                '.swiper-slide-active',
                '.swiper-slide',
                '.video-card',
                '.feed-item',
                '.kwai-player-container',
                '.bpx-player-container',
                '.player-container',
              ]);

              // Check if this video is in the top-most uncovered layer (e.g. search modal / profile liked modal on top of background feed)
              let isUncovered = true;
              if (hasViewport && typeof document.elementFromPoint === 'function') {
                try {
                  const cx = Math.min(vw - 10, Math.max(10, Math.round(Math.max(0, rect.left) + Math.min(vw, rect.right)) / 2));
                  const cy = Math.min(vh - 10, Math.max(10, Math.round(Math.max(0, rect.top) + Math.min(vh, rect.bottom)) / 2));
                  const hitEl = document.elementFromPoint(cx, cy);
                  if (hitEl) {
                    const container = slideContainer || v.parentElement?.parentElement || v.parentElement;
                    if (container && !container.contains(hitEl) && !v.contains(hitEl) && !hitEl.contains(v)) {
                      isUncovered = false;
                    }
                  }
                } catch {}
              }

              let score = 0;
              if (!v.paused && !v.ended && v.readyState >= 1) score += 6000;
              if (isUncovered) score += 4000;
              if (v.closest && v.closest('[data-e2e="detail-video"], .modal-video-container')) score += 3500;
              if (v.closest && v.closest('[data-e2e="feed-active-video"], .swiper-slide-active, .active-video')) score += 1500;

              // Route-aware priority boost: when on /search or /user, strongly prefer videos inside search/user/modal containers
              // over any leftover recommendation feed video kept alive in the background DOM.
              if ((isSearchRoute || isUserRoute) && v.closest) {
                if (
                  v.closest(
                    '[data-e2e="detail-video"], .modal-video-container, [data-e2e="search-card-video"], [data-e2e*="search"], [data-e2e*="user-"], [id*="search"]'
                  )
                ) {
                  score += 5000;
                } else if (v.closest('[data-e2e="recommend-feed"], .recommend-feed')) {
                  score -= 8000;
                }
              }

              // If urlTargetId matches a DOM attribute on the video's slide container, boost decisively
              if (urlTargetId && slideContainer && typeof slideContainer.getAttribute === 'function') {
                const cVid =
                  slideContainer.getAttribute('data-e2e-vid') ||
                  slideContainer.getAttribute('data-aweme-id') ||
                  slideContainer.getAttribute('data-id') ||
                  slideContainer.querySelector?.('[data-e2e-vid]')?.getAttribute?.('data-e2e-vid') ||
                  '';
                if (cVid === urlTargetId) score += 8000;
              }

              if (v.currentTime > 0 && v.readyState >= 1) score += 800;
              score += Math.round(visRatio * 600) + Math.min(500, Math.round(visArea / 1500));

              candidates.push({ v, score, vDirectSrc });
            }

            if (candidates.length === 0) return null;
            candidates.sort((a, b) => b.score - a.score);
            const winner = candidates[0].v;
            for (let i = 1; i < candidates.length; i++) {
              if (candidates[i].vDirectSrc && candidates[i].vDirectSrc !== candidates[0].vDirectSrc) {
                addInactiveUrl(candidates[i].vDirectSrc);
              }
            }
            return winner;
          };

          const bestVideo = findBestVideoElement();
          if (bestVideo) {
            const directSrc = getDirectHttpSrc(bestVideo);
            if (directSrc) {
              result.videoUrl = directSrc;
              addMediaHint(extractUrlFileKey(directSrc));
            }
            if (bestVideo.poster) {
              if (!result.coverUrl) result.coverUrl = bestVideo.poster;
              addMediaHint(extractUrlFileKey(bestVideo.poster));
            }
          }

          // Helper to walk React Fiber / Props on a DOM element, its ancestors, and optional extra start elements
          const walkReactFibers = (startInput, visitor, maxLevels = 40) => {
            const startList = Array.isArray(startInput) ? startInput.filter(Boolean) : [startInput].filter(Boolean);
            if (startList.length === 0) return;
            const visitedFibers = new Set();
            const visitedEls = new Set();

            for (const startEl of startList) {
              let domCur = startEl;
              let domDepth = 0;
              while (domCur && domDepth < 16 && !visitedEls.has(domCur)) {
                visitedEls.add(domCur);
                const keys = Object.keys(domCur);
                for (const k of keys) {
                  if (k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$')) {
                    let fiber = domCur[k];
                    let fDepth = 0;
                    while (fiber && fDepth < maxLevels && !visitedFibers.has(fiber)) {
                      visitedFibers.add(fiber);
                      if (fiber.memoizedProps && visitor(fiber.memoizedProps) === true) return;
                      if (fiber.pendingProps && visitor(fiber.pendingProps) === true) return;
                      let st = fiber.memoizedState;
                      let sDepth = 0;
                      while (st && sDepth < 12) {
                        const rawVal = st.memoizedState ?? st.baseState ?? st;
                        if (rawVal && typeof rawVal === 'object') {
                          if (visitor(rawVal) === true) return;
                          if (rawVal.current && typeof rawVal.current === 'object' && visitor(rawVal.current) === true) return;
                        }
                        st = st.next;
                        sDepth++;
                      }
                      fiber = fiber.return;
                      fDepth++;
                    }
                  } else if (k.startsWith('__reactProps$')) {
                    const props = domCur[k];
                    if (props && visitor(props) === true) return;
                  }
                }
                domCur = domCur.parentElement;
                domDepth++;
              }
            }
          };

          // Helper to walk Vue 2 / Vue 3 component instances on a DOM element & its ancestors
          const walkVueComponents = (startEl, visitor, maxLevels = 20) => {
            if (!startEl) return;
            let cur = startEl;
            let depth = 0;
            while (cur && depth < maxLevels) {
              try {
                if (cur.__vue__) {
                  const v2 = cur.__vue__;
                  if (visitor(v2.$props || v2) === true) return;
                  if (v2.$data && visitor(v2.$data) === true) return;
                  if (visitor(v2) === true) return;
                }
                if (cur.__vueParentComponent) {
                  let comp = cur.__vueParentComponent;
                  let cDepth = 0;
                  while (comp && cDepth < 15) {
                    if (comp.props && visitor(comp.props) === true) return;
                    if (comp.setupState && visitor(comp.setupState) === true) return;
                    if (comp.data && visitor(comp.data) === true) return;
                    if (comp.ctx && visitor(comp.ctx) === true) return;
                    comp = comp.parent;
                    cDepth++;
                  }
                }
                if (cur._vnode?.component) {
                  let c = cur._vnode.component;
                  let cDepth = 0;
                  while (c && cDepth < 12) {
                    if (c.props && visitor(c.props) === true) return;
                    if (c.setupState && visitor(c.setupState) === true) return;
                    if (c.data && visitor(c.data) === true) return;
                    c = c.parent;
                    cDepth++;
                  }
                }
              } catch {}
              cur = cur.parentElement;
              depth++;
            }
          };

          // Platform-specific deep state inspection
          if (platform === 'bilibili') {
            const playinfo = window.__playinfo__;
            const initState = window.__INITIAL_STATE__;
            const sp = new URLSearchParams(location.search || '');
            const currentP = parseInt(sp.get('p') || '1', 10) || 1;
            const urlBvid =
              sp.get('bvid') ||
              location.pathname.match(/\\/video\\/(BV[0-9a-zA-Z]+)/i)?.[1] ||
              initState?.bvid ||
              initState?.videoData?.bvid ||
              '';
            if (urlBvid) {
              result.activeMediaId = urlBvid;
              addMediaHint(urlBvid);
              result.canonicalUrl = currentP > 1
                ? 'https://www.bilibili.com/video/' + urlBvid + '?p=' + currentP
                : 'https://www.bilibili.com/video/' + urlBvid;
            }

            const domTitle = document.querySelector('h1.video-title, .video-title, .bili-video-card__info--tit')?.textContent?.trim();
            const isStateMatchingUrl = !urlBvid || initState?.bvid === urlBvid || initState?.videoData?.bvid === urlBvid;

            if (isStateMatchingUrl && initState?.videoData?.title) {
              result.title = initState.videoData.title;
            } else if (domTitle) {
              result.title = domTitle;
            }
            if (isStateMatchingUrl && initState?.videoData?.owner?.name) {
              result.author = initState.videoData.owner.name;
            }
            if (isStateMatchingUrl && initState?.videoData?.pic) {
              result.coverUrl = initState.videoData.pic;
            }

            let activeCid =
              isStateMatchingUrl
                ? (initState?.videoData?.pages?.[currentP - 1]?.cid || initState?.cid || initState?.videoData?.cid)
                : null;

            // Use window.__playinfo__ only when it matches the current video page (not stale after SPA navigation)
            if (isStateMatchingUrl && currentP === 1 && playinfo?.data?.dash) {
              const videos = playinfo.data.dash.video || [];
              const audios = playinfo.data.dash.audio || [];
              if (videos.length > 0) {
                const sortedV = [...videos].sort((a, b) => (b.id || 0) - (a.id || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
                result.videoUrl = sortedV[0].baseUrl || sortedV[0].base_url || result.videoUrl;
                result.qualityLabel = 'B站 DASH 高清原画流';
              }
              if (audios.length > 0) {
                const sortedA = [...audios].sort((a, b) => (b.id || 0) - (a.id || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
                result.audioUrl = sortedA[0].baseUrl || sortedA[0].base_url || '';
              }
            } else if (isStateMatchingUrl && currentP === 1 && playinfo?.data?.durl?.length > 0) {
              result.videoUrl = playinfo.data.durl[0].url || result.videoUrl;
              result.qualityLabel = 'B站 MP4 直链流';
            } else if (playinfo?.data) {
              // Blacklist stale initial __playinfo__ streams after SPA navigation so passive sniffer never selects the previous video
              for (const v of playinfo.data.dash?.video || []) {
                addInactiveUrl(v.baseUrl || v.base_url || '');
              }
              for (const d of playinfo.data.durl || []) {
                addInactiveUrl(d.url || '');
              }
            }

            if (activeCid) {
              addMediaHint(String(activeCid));
            }

            // Live Bilibili API fallback for SPA navigation, multi-part (?p=), Favorites/Liked playlists (/list/ml...), or search playback
            if (urlBvid && (!result.videoUrl || !isStateMatchingUrl || currentP > 1)) {
              try {
                if (!activeCid || !isStateMatchingUrl) {
                  const viewResp = await fetch(
                    'https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(urlBvid),
                    { credentials: 'include' }
                  );
                  const viewJson = await viewResp.json();
                  const vData = viewJson?.data;
                  if (vData) {
                    if (vData.title) result.title = vData.title;
                    if (vData.owner?.name) result.author = vData.owner.name;
                    if (vData.pic) result.coverUrl = vData.pic;
                    activeCid = vData.pages?.[currentP - 1]?.cid || vData.cid || activeCid;
                    if (activeCid) addMediaHint(String(activeCid));
                  }
                }
                if (activeCid) {
                  const playResp = await fetch(
                    'https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(urlBvid) +
                    '&cid=' + encodeURIComponent(activeCid) + '&qn=80&fnval=1&platform=html5&high_quality=1',
                    { credentials: 'include' }
                  );
                  const playJson = await playResp.json();
                  const durl = playJson?.data?.durl?.[0]?.url;
                  if (durl) {
                    result.videoUrl = durl;
                    result.qualityLabel = 'B站高清 MP4 直链流';
                  }
                }
              } catch {}
            }

            // Bilibili Dynamic / Opus 图文提取
            const dynImgs = Array.from(document.querySelectorAll(
              '.bili-dyn-card-images img, .opus-module-content img, .bili-album__preview__picture__img, .dyn-card-opus__pics img'
            ))
              .map(img => img.getAttribute('src') || img.getAttribute('data-src') || '')
              .filter(Boolean);
            if (dynImgs.length > 0) {
              result.imageUrls.push(...dynImgs);
              if (location.hostname.includes('t.bilibili.com') || location.pathname.includes('/opus/')) {
                result.isImagePost = true;
              }
            }
          } else if (platform === 'xiaohongshu') {
            const modalRoot = document.querySelector('#noteContainer, .note-detail-mask, .note-container') || document;
            const domModalTitle = modalRoot.querySelector('#detail-title, .title, .note-content .title')?.textContent?.trim() || '';
            const domModalDesc = modalRoot.querySelector('#detail-desc, .desc, .note-content .desc')?.textContent?.trim() || '';
            const domModalAuthor = modalRoot.querySelector('.author-container .username, .author-wrapper .name, .user-name')?.textContent?.trim() || '';

            const state = window.__INITIAL_STATE__;
            const noteMap = state?.note?.noteDetailMap || {};
            const currentNoteId =
              state?.note?.currentNoteId?.value ||
              state?.note?.currentNoteId ||
              state?.note?.firstNoteId?.value ||
              urlTargetId ||
              '';

            const noteCandidates = [];
            const scoreXhsCandidate = (candidate, keyHint = '') => {
              if (!candidate || typeof candidate !== 'object') return;
              const cId = String(candidate.noteId || candidate.id || keyHint || '');
              let score = 10;
              if (urlTargetId && cId === String(urlTargetId)) score += 8000;
              if (cId && (location.pathname.includes(cId) || location.href.includes(cId))) score += 5000;
              if (currentNoteId && cId === String(currentNoteId)) score += 4000;
              const cTitle = (candidate.title || '').trim();
              const cDesc = (candidate.desc || '').trim();
              if (domModalTitle && cTitle && (cTitle === domModalTitle || domModalTitle.includes(cTitle))) {
                score += 6000;
              } else if (domModalDesc && cDesc && domModalDesc.slice(0, 16) === cDesc.slice(0, 16)) {
                score += 4500;
              }
              if (domModalAuthor && candidate.user?.nickname === domModalAuthor) {
                score += 1500;
              }
              noteCandidates.push({ candidate, score });
            };

            const validNoteMapKeys = Object.keys(noteMap).filter(k => k && k !== 'undefined' && k !== 'null');
            for (const key of validNoteMapKeys) {
              const entry = noteMap[key];
              const candidate = entry?.note?.value || entry?.note || entry?.value?.note;
              if (candidate) {
                scoreXhsCandidate(candidate, key);
              }
            }

            // Always inspect Vue 3 component state on #noteContainer or bestVideo for search/liked modals
            // so a stale noteDetailMap entry from a previously closed note never outranks the live modal component.
            if (bestVideo || modalRoot !== document) {
              walkVueComponents(bestVideo || modalRoot, (obj) => {
                const rawCand = obj?.note?.value || obj?.note || obj?.noteDetail?.value || obj?.noteDetail;
                const cand = rawCand?.value || rawCand;
                if (cand && typeof cand === 'object' && (cand.video || cand.imageList || cand.noteId || cand.id)) {
                  scoreXhsCandidate(cand, cand.noteId || cand.id || '');
                  if (noteCandidates.length > 0) {
                    noteCandidates[noteCandidates.length - 1].score += 2500;
                  }
                  return true;
                }
                return false;
              });
            }

            noteCandidates.sort((a, b) => b.score - a.score);
            const activeNote =
              noteCandidates.length > 0 && (noteCandidates[0].score > 10 || validNoteMapKeys.length === 1)
                ? noteCandidates[0].candidate
                : null;

            if (activeNote) {
              const noteId = activeNote.noteId || activeNote.id || '';
              if (noteId) {
                result.activeMediaId = String(noteId);
                addMediaHint(String(noteId));
                result.canonicalUrl = 'https://www.xiaohongshu.com/explore/' + String(noteId);
              }
              if (activeNote.title || activeNote.desc) {
                result.title = (activeNote.title || activeNote.desc).slice(0, 80);
              }
              if (activeNote.user?.nickname) {
                result.author = activeNote.user.nickname;
              }
              const originKey = activeNote.video?.consumer?.originVideoKey;
              if (originKey) {
                result.videoUrl = 'https://sns-video-bd.xhscdn.com/' + String(originKey).replace(/^\\/+/, '');
                result.qualityLabel = '小红书无水印原片直链';
                addMediaHint(extractUrlFileKey(String(originKey)));
              } else {
                const streams = [
                  ...(activeNote.video?.media?.stream?.h264 || []),
                  ...(activeNote.video?.media?.stream?.h265 || []),
                ];
                if (streams.length > 0) {
                  streams.sort((a, b) => (b.height || b.size || 0) - (a.height || a.size || 0));
                  if (streams[0]?.masterUrl) {
                    result.videoUrl = streams[0].masterUrl;
                    result.qualityLabel = '小红书高清视频流';
                  }
                }
              }
              if (Array.isArray(activeNote.imageList) && activeNote.imageList.length > 0) {
                for (const img of activeNote.imageList) {
                  const u = img.urlDefault || img.urlPre || (img.infoList && img.infoList[0]?.url) || '';
                  if (u) result.imageUrls.push(u);
                  if (!result.videoUrl && img.stream?.h264?.[0]?.masterUrl) {
                    result.videoUrl = img.stream.h264[0].masterUrl;
                    result.qualityLabel = '小红书实况图文视频流';
                  }
                }
                if (activeNote.type !== 'video' && !originKey && !result.videoUrl) {
                  result.isImagePost = true;
                }
              }
            }
            if (domModalTitle) {
              result.title = domModalTitle;
            }
            if (!result.author && domModalAuthor) {
              result.author = domModalAuthor;
            }
            const xhsSlideImgs = Array.from(modalRoot.querySelectorAll(
              '.swiper-slide:not(.swiper-slide-duplicate) img, .note-slider-img, .media-container img'
            ))
              .map(img => img.getAttribute('src') || '')
              .filter(u => u && !u.includes('avatar'));
            if (xhsSlideImgs.length > 0 && result.imageUrls.length === 0) {
              result.imageUrls.push(...xhsSlideImgs);
              if (!result.videoUrl) result.isImagePost = true;
            }
          } else if (platform === 'douyin') {
            // CRITICAL: Scope activeRoot strictly to bestVideo's outer slide/card/modal container!
            // Priority order checks outer containers BEFORE [data-e2e="video-player-container"] so activeRoot
            // includes sibling .video-info-detail ([data-e2e="video-desc"], [data-e2e="video-author-name"]) and outer data-e2e-vid.
            let activeRoot = null;
            if (bestVideo) {
              activeRoot = resolveSingleVideoRoot(bestVideo, [
                '[data-e2e="detail-video"]',
                '.modal-video-container',
                '[data-e2e="feed-active-video"]',
                '[data-e2e="search-card-video"]',
                '.swiper-slide-active',
              ]);
              if (!activeRoot && typeof bestVideo.closest === 'function') {
                activeRoot = bestVideo.closest('[data-e2e="video-player-container"]');
              }
            }
            if (!activeRoot) {
              const allActiveFeeds = Array.from(document.querySelectorAll('[data-e2e="detail-video"], [data-e2e="feed-active-video"]')).filter(isElementVisible);
              // Foreground modals appear later in DOM order than background feeds
              activeRoot = allActiveFeeds.length > 0 ? allActiveFeeds[allActiveFeeds.length - 1] : document;
            }

            const activeVideoEl = bestVideo || (activeRoot !== document && activeRoot.querySelector ? activeRoot.querySelector('video') : null);
            if (activeVideoEl) {
              const activeDirectSrc = getDirectHttpSrc(activeVideoEl);
              if (activeDirectSrc) result.videoUrl = activeDirectSrc;
            }

            // Pre-extract DOM-level awemeId, title, author, cover file key, and duration on activeRoot
            // so we can accurately score multiple aweme candidates found in React Fiber trees!
            let domAwemeId = '';
            if (activeVideoEl && typeof activeVideoEl.closest === 'function') {
              const vidHolder = activeVideoEl.closest('[data-e2e-vid], [data-aweme-id], [data-id]');
              if (vidHolder && typeof vidHolder.getAttribute === 'function') {
                const rawVid = vidHolder.getAttribute('data-e2e-vid') || vidHolder.getAttribute('data-aweme-id') || vidHolder.getAttribute('data-id') || '';
                if (/^\\d{10,25}$/.test(rawVid)) domAwemeId = rawVid;
              }
            }
            if (!domAwemeId && activeRoot && activeRoot !== document) {
              const vidAttr =
                (typeof activeRoot.getAttribute === 'function' &&
                  (activeRoot.getAttribute('data-e2e-vid') || activeRoot.getAttribute('data-aweme-id') || activeRoot.getAttribute('data-id'))) ||
                activeRoot.querySelector?.('[data-e2e-vid]')?.getAttribute?.('data-e2e-vid') ||
                activeRoot.querySelector?.('a[href*="/video/"]')?.getAttribute?.('href')?.match(/\\/video\\/(\\d{10,25})/)?.[1] ||
                '';
              if (vidAttr && /^\\d{10,25}$/.test(vidAttr)) {
                domAwemeId = vidAttr;
              }
            }
            if (domAwemeId && !result.activeMediaId) {
              result.activeMediaId = domAwemeId;
              addMediaHint(domAwemeId);
            }

            const scopedTitleEl =
              (activeRoot && activeRoot !== document && activeRoot.querySelector &&
                activeRoot.querySelector('[data-e2e="video-desc"], .video-info-detail .title, .arnSiSbK, [data-e2e="search-card-title"]')) ||
              null;
            const domDescText = scopedTitleEl?.textContent?.trim() || '';
            const scopedAuthorEl =
              (activeRoot && activeRoot !== document && activeRoot.querySelector &&
                activeRoot.querySelector('[data-e2e="video-author-name"], [data-e2e="user-title"]')) ||
              null;
            const domAuthorText = scopedAuthorEl?.textContent?.trim()?.replace(/^@/, '') || '';
            const activePosterKey = extractUrlFileKey(activeVideoEl?.poster || '');
            const activeDurMs = activeVideoEl && activeVideoEl.duration > 0 ? activeVideoEl.duration * 1000 : 0;

            // Helper to extract Douyin watermark-free video URL & metadata from an aweme/video object
            const extractFromDouyinAwemeObj = (obj) => {
              if (!obj || typeof obj !== 'object') return null;
              const vObj = obj.video || (obj.playAddr || obj.play_addr || obj.bitRateList ? obj : null);
              let streamUrl = '';

              const pickBestDouyinUrl = (list) => {
                if (!Array.isArray(list)) return '';
                const urls = [];
                for (const item of list) {
                  if (typeof item === 'string') {
                    const u = toHttpUrl(item);
                    if (u) urls.push(u);
                  } else if (item && typeof item === 'object') {
                    const u = toHttpUrl(item.src || item.url || item.main_url || '');
                    if (u) urls.push(u);
                    if (Array.isArray(item.urlList || item.url_list)) {
                      for (const sub of (item.urlList || item.url_list)) {
                        const su = toHttpUrl(sub);
                        if (su) urls.push(su);
                      }
                    }
                  }
                }
                return (
                  urls.find(u => u.includes('/aweme/v1/play') || u.includes('douyinvod.com')) ||
                  urls[0] ||
                  ''
                );
              };

              if (vObj) {
                const bitRates = vObj.bitRateList || vObj.bit_rate;
                if (Array.isArray(bitRates) && bitRates.length > 0) {
                  const sorted = [...bitRates].sort((a, b) => (b.bitRate || b.bit_rate || 0) - (a.bitRate || a.bit_rate || 0));
                  for (const br of sorted) {
                    const u = pickBestDouyinUrl(br.playAddr || br.play_addr?.url_list || br.play_addr);
                    if (u) {
                      streamUrl = u;
                      break;
                    }
                  }
                }
                if (!streamUrl) {
                  streamUrl =
                    pickBestDouyinUrl(vObj.playAddr) ||
                    pickBestDouyinUrl(vObj.play_addr?.url_list) ||
                    toHttpUrl(vObj.playApi || vObj.play_addr?.uri || '');
                }
              }

              // Also support XGPlayer config.url array/string directly on player props
              if (!streamUrl && (obj.url || obj.playUrl || obj.config?.url)) {
                const rawU = obj.url || obj.playUrl || obj.config?.url;
                streamUrl = Array.isArray(rawU) ? pickBestDouyinUrl(rawU) : toHttpUrl(rawU);
              }

              const awemeId = String(obj.awemeId || obj.aweme_id || obj.group_id || obj.vid || '');
              const videoUri = String(vObj?.vid || vObj?.play_addr?.uri || vObj?.playAddrUri || '');
              const desc = obj.desc || obj.title || obj.caption || '';
              const author = obj.author?.nickname || obj.authorInfo?.nickname || obj.user?.nickname || '';
              const cover =
                vObj?.cover?.url_list?.[0] ||
                vObj?.originCover?.url_list?.[0] ||
                vObj?.coverUrl ||
                obj.coverUrl ||
                '';
              const duration = Number(vObj?.duration || obj.duration || 0);
              const rawImgs = obj.images || obj.image_infos || obj.imgBitrate || [];
              const imgList = [];
              if (Array.isArray(rawImgs)) {
                for (const im of rawImgs) {
                  const iu =
                    im?.url_list?.[0] ||
                    im?.urlList?.[0] ||
                    im?.download_url_list?.[0] ||
                    (typeof im === 'string' ? im : '');
                  if (iu && toHttpUrl(iu)) imgList.push(toHttpUrl(iu));
                }
              }

              if (!streamUrl && !awemeId && imgList.length === 0) return null;
              return { streamUrl, awemeId, videoUri, desc, author, cover, duration, imgList };
            };

            // 1. Check XGPlayer instance on activeVideoEl or activeRoot
            const playerContainers = [
              activeVideoEl,
              activeVideoEl?.parentElement,
              activeRoot !== document && activeRoot?.querySelector ? activeRoot.querySelector('.xgplayer') : null,
              activeRoot !== document && activeRoot?.querySelector ? activeRoot.querySelector('[data-e2e="video-player-container"]') : null,
            ].filter(Boolean);
            for (const pc of playerContainers) {
              const pInst = pc.player || pc.__player__ || pc._player;
              if (pInst) {
                const extracted = extractFromDouyinAwemeObj(pInst.config || pInst);
                if (extracted?.streamUrl && !result.videoUrl) {
                  result.videoUrl = extracted.streamUrl;
                }
              }
            }

            // 2. Walk React Fiber tree starting from activeVideoEl AND inner React mount nodes inside activeRoot
            // (since XGPlayer creates <video> imperatively without __reactFiber$ on <video> itself)
            const fiberCandidates = [];
            const seenAwemeKeys = new Set();

            const collectDouyinCandidates = (rootObj, depth = 0, seen = new Set()) => {
              if (!rootObj || typeof rootObj !== 'object' || depth > 5 || seen.has(rootObj)) return;
              seen.add(rootObj);
              if (Array.isArray(rootObj)) {
                for (let i = 0; i < Math.min(rootObj.length, 25); i++) {
                  collectDouyinCandidates(rootObj[i], depth + 1, seen);
                }
                return;
              }
              const direct = extractFromDouyinAwemeObj(rootObj);
              if (direct && (direct.streamUrl || direct.imgList.length > 0)) {
                const dedupKey = (direct.awemeId || '') + '|' + (direct.streamUrl || '') + '|' + (direct.desc || '').slice(0, 20);
                if (!seenAwemeKeys.has(dedupKey)) {
                  seenAwemeKeys.add(dedupKey);
                  fiberCandidates.push(direct);
                }
              }
              const subKeys = [
                'awemeInfo', 'aweme', 'data', 'item', 'cardData', 'detail', 'videoData',
                'currentAweme', 'awemeDetail', 'cellRoom', 'rawData', 'awemeList', 'list',
                'items', 'cards', 'video', 'aweme_info', 'current', 'value',
              ];
              for (const k of subKeys) {
                if (rootObj[k] && typeof rootObj[k] === 'object') {
                  collectDouyinCandidates(rootObj[k], depth + 1, seen);
                }
              }
            };

            const fiberStartNodes = [
              activeVideoEl,
              activeRoot !== document ? activeRoot : null,
              activeRoot !== document && activeRoot?.querySelector ? activeRoot.querySelector('[data-e2e="video-player-container"]') : null,
              activeRoot !== document && activeRoot?.querySelector ? activeRoot.querySelector('.xgplayer') : null,
              scopedTitleEl,
              scopedAuthorEl,
              activeRoot !== document && activeRoot?.querySelector ? activeRoot.querySelector('.video-info-detail') : null,
            ].filter(Boolean);

            walkReactFibers(fiberStartNodes, (propsOrState) => {
              collectDouyinCandidates(propsOrState);
              if ((urlTargetId || domAwemeId) && fiberCandidates.some(c => c.awemeId && (c.awemeId === urlTargetId || c.awemeId === domAwemeId))) {
                return true;
              }
              return false;
            });

            // Score all collected Douyin candidates against URL, DOM awemeId, visible title/author, poster, and duration
            let fiberMatched = null;
            if (fiberCandidates.length > 0) {
              const scored = fiberCandidates.map((cand, idx) => {
                let s = 100 - idx;
                if (urlTargetId && cand.awemeId) {
                  if (cand.awemeId === urlTargetId) s += 15000;
                  else s -= 10000;
                }
                if (domAwemeId && cand.awemeId) {
                  if (cand.awemeId === domAwemeId) s += 12000;
                  else s -= 6000;
                }
                if (result.videoUrl && cand.streamUrl && cand.streamUrl.split('?')[0] === result.videoUrl.split('?')[0]) {
                  s += 9000;
                }
                const cDesc = (cand.desc || '').replace(/\\s+/g, ' ').trim();
                const cleanDomDesc = domDescText.replace(/\\s+/g, ' ').trim();
                if (cDesc && cleanDomDesc && (cleanDomDesc.includes(cDesc.slice(0, 12)) || cDesc.includes(cleanDomDesc.slice(0, 12)))) {
                  s += 7000;
                }
                if (domAuthorText && cand.author && cand.author.replace(/^@/, '') === domAuthorText) {
                  s += 3000;
                }
                if (activePosterKey && cand.cover && extractUrlFileKey(cand.cover) === activePosterKey) {
                  s += 5000;
                }
                if (activeDurMs > 0 && cand.duration > 0) {
                  const candMs = cand.duration < 1000 ? cand.duration * 1000 : cand.duration;
                  if (Math.abs(candMs - activeDurMs) < 1500) s += 1500;
                }
                return { cand, s };
              });
              scored.sort((a, b) => b.s - a.s);
              if (scored[0].s > -2000) {
                fiberMatched = scored[0].cand;
              }
              for (let i = 0; i < scored.length; i++) {
                const c = scored[i].cand;
                if (c !== fiberMatched && c.streamUrl && c.streamUrl !== fiberMatched?.streamUrl) {
                  addInactiveUrl(c.streamUrl);
                }
              }
            }

            // Also collect Fiber video URLs from inactive <video> elements so preloaded streams are blacklisted
            for (const otherV of Array.from(document.querySelectorAll('video'))) {
              if (otherV === activeVideoEl) continue;
              walkReactFibers(otherV, (propsOrState) => {
                const beforeLen = fiberCandidates.length;
                collectDouyinCandidates(propsOrState);
                if (fiberCandidates.length > beforeLen) {
                  for (let i = beforeLen; i < fiberCandidates.length; i++) {
                    const otherFound = fiberCandidates[i];
                    if (otherFound?.streamUrl && otherFound.streamUrl !== fiberMatched?.streamUrl) {
                      addInactiveUrl(otherFound.streamUrl);
                    }
                  }
                  return true;
                }
                return false;
              }, 15);
            }

            if (fiberMatched) {
              if (fiberMatched.streamUrl) {
                result.videoUrl = fiberMatched.streamUrl;
                addMediaHint(extractUrlFileKey(fiberMatched.streamUrl));
              }
              if (fiberMatched.desc) result.title = String(fiberMatched.desc).slice(0, 80);
              if (fiberMatched.author) result.author = String(fiberMatched.author);
              if (fiberMatched.cover && !result.coverUrl) result.coverUrl = toHttpUrl(fiberMatched.cover);
              if (fiberMatched.awemeId) {
                result.activeMediaId = fiberMatched.awemeId;
                addMediaHint(fiberMatched.awemeId);
              }
              if (fiberMatched.videoUri) {
                addMediaHint(fiberMatched.videoUri);
              }
              if (fiberMatched.imgList?.length > 0) {
                result.imageUrls.push(...fiberMatched.imgList);
              }
            }

            // 3. In-page Douyin Detail API fallback if activeMediaId (e.g. ?modal_id=... in Search or Liked Videos) is known but videoUrl is still empty
            if (result.activeMediaId && !result.videoUrl && result.imageUrls.length === 0) {
              try {
                const detailResp = await fetch(
                  'https://www.douyin.com/aweme/v1/web/aweme/detail/?device_platform=webapp&aid=6383&aweme_id=' +
                    encodeURIComponent(result.activeMediaId),
                  { credentials: 'include' }
                );
                const detailJson = await detailResp.json();
                const detailFromApi = extractFromDouyinAwemeObj(detailJson?.aweme_detail);
                if (detailFromApi) {
                  if (detailFromApi.streamUrl) result.videoUrl = detailFromApi.streamUrl;
                  if (detailFromApi.desc && !result.title) result.title = detailFromApi.desc.slice(0, 80);
                  if (detailFromApi.author && !result.author) result.author = detailFromApi.author;
                  if (detailFromApi.videoUri) addMediaHint(detailFromApi.videoUri);
                  if (detailFromApi.imgList?.length > 0) result.imageUrls.push(...detailFromApi.imgList);
                }
              } catch {}
            }

            // 4. Scoped DOM fallback for title & author (strictly inside activeRoot first!)
            if (!fiberMatched?.desc) {
              const titleEl =
                scopedTitleEl ||
                (activeRoot === document
                  ? document.querySelector('[data-e2e="video-desc"], .video-info-detail .title, .arnSiSbK')
                  : null);
              if (titleEl && titleEl.textContent?.trim()) {
                result.title = titleEl.textContent.trim().slice(0, 80);
              }
            }
            if (!result.author) {
              const authorEl =
                scopedAuthorEl ||
                (activeRoot === document
                  ? document.querySelector('[data-e2e="video-author-name"], [data-e2e="user-title"]')
                  : null);
              if (authorEl && authorEl.textContent?.trim()) {
                result.author = authorEl.textContent.trim().replace(/^@/, '');
              }
            }

            // Douyin image-note detection ONLY for real image posts (/note/ route or dedicated image-note gallery),
            // never scrape video covers from .focusPanel into imageUrls.
            const galleryEl = (activeRoot && activeRoot !== document)
              ? activeRoot.querySelector('[data-e2e="aweme-images"], [data-e2e="note-images"], .note-image-container')
              : document.querySelector('[data-e2e="aweme-images"]');
            if (galleryEl || location.pathname.includes('/note/')) {
              const scopeForImgs = galleryEl || activeRoot || document;
              const dyImgs = Array.from(scopeForImgs.querySelectorAll('img[src*="douyinpic.com"], img[src*="byteimg"]'))
                .map(img => img.getAttribute('src') || '')
                .filter(u => u && !u.includes('avatar') && !u.includes('100x100') && !u.includes('tplv-dy-360p'));
              if (dyImgs.length > 0 && result.imageUrls.length === 0) {
                result.imageUrls.push(...dyImgs);
              }
              if (dyImgs.length > 0 && !result.videoUrl) {
                result.isImagePost = true;
              }
            }
            if (result.activeMediaId && /^\\d{10,25}$/.test(result.activeMediaId)) {
              result.canonicalUrl = result.isImagePost
                ? 'https://www.douyin.com/note/' + result.activeMediaId
                : 'https://www.douyin.com/video/' + result.activeMediaId;
            }
            if (result.videoUrl) {
              result.qualityLabel = '抖音高清无水印原片流';
            }
          } else if (platform === 'kuaishou') {
            // Scope activeRoot to bestVideo's single-video slide/card container (never fall back to document if bestVideo exists)
            let activeRoot = null;
            if (bestVideo) {
              activeRoot = resolveSingleVideoRoot(bestVideo, [
                '.kwai-player-container',
                '.player-container',
                '.video-card',
                '.feed-item',
                '.short-video-player',
                '.search-video-item',
                '.swiper-slide-active',
              ]);
            }
            if (!activeRoot) activeRoot = document;

            // Merge all Apollo / Initial State sources so SSR __APOLLO_STATE__.defaultClient does not
            // shadow newly fetched items in window.__APOLLO_CLIENT__.cache.extract() after scrolling or searching.
            const apolloRaw = Object.assign(
              {},
              window.__INITIAL_STATE__ || {},
              window.__APOLLO_STATE__ || {},
              window.__APOLLO_STATE__?.defaultClient || {},
              (typeof window.__APOLLO_CLIENT__?.cache?.extract === 'function' ? window.__APOLLO_CLIENT__.cache.extract() : null) ||
                window.__APOLLO_CLIENT__?.cache?.data?.data ||
                {}
            );

            const resolveRef = (val) => {
              if (val && typeof val === 'object' && typeof val.__ref === 'string' && apolloRaw[val.__ref]) {
                return apolloRaw[val.__ref];
              }
              return val;
            };

            const extractKuaishouPhoto = (rawObj) => {
              const obj = resolveRef(rawObj);
              if (!obj || typeof obj !== 'object') return null;
              let streamUrl = '';

              const manifest = resolveRef(obj.manifest || obj.manifestH265 || obj.videoResource?.h264 || obj.videoResource?.hevc);
              if (manifest && typeof manifest === 'object') {
                const adaptSet = Array.isArray(manifest.adaptationSet) ? manifest.adaptationSet : [];
                for (const ad of adaptSet) {
                  const resolvedAd = resolveRef(ad);
                  const reps = Array.isArray(resolvedAd?.representation) ? resolvedAd.representation : [];
                  if (reps.length > 0) {
                    const resolvedReps = reps.map(resolveRef).filter(Boolean);
                    resolvedReps.sort((a, b) => (b.maxBitrate || b.bitrate || b.height || 0) - (a.maxBitrate || a.bitrate || a.height || 0));
                    const topRep = resolvedReps[0];
                    const u = toHttpUrl(topRep?.url || (Array.isArray(topRep?.backupUrl) ? topRep.backupUrl[0] : '') || '');
                    if (u) {
                      streamUrl = u;
                      break;
                    }
                  }
                }
              }

              if (!streamUrl) {
                streamUrl =
                  toHttpUrl(obj.photoUrl || obj.mp4Url || obj.photoH265Url || '') ||
                  toHttpUrl(Array.isArray(obj.mainMvUrls) ? obj.mainMvUrls[0]?.url : '') ||
                  toHttpUrl(Array.isArray(obj.main_mv_urls) ? obj.main_mv_urls[0]?.url : '');
              }

              // Support Kuaishou multi-image Atlas ("图集") posts in /brilliant or /short-video
              const rawAtlasImgs =
                obj.imgUrls ||
                obj.atlas?.list ||
                obj.ext_params?.atlas?.list ||
                obj.imageList ||
                [];
              const imgList = [];
              if (Array.isArray(rawAtlasImgs)) {
                const cdnHost =
                  (Array.isArray(obj.atlas?.cdn) && obj.atlas.cdn[0]) ||
                  (Array.isArray(obj.ext_params?.atlas?.cdn) && obj.ext_params.atlas.cdn[0]) ||
                  'tx2.a.kwimgs.com';
                for (const item of rawAtlasImgs) {
                  const rawU = typeof item === 'string' ? item : (item?.url || item?.src || '');
                  if (!rawU) continue;
                  const fullU = toHttpUrl(rawU) || (rawU.startsWith('/') ? 'https://' + cdnHost + rawU : '');
                  if (fullU && !imgList.includes(fullU)) imgList.push(fullU);
                }
              }

              const photoId = String(obj.id || obj.photoId || obj.photo_id || '');
              const caption = (obj.caption || obj.title || '').trim();
              const userObj = resolveRef(obj.user || obj.author);
              const author = (userObj?.name || userObj?.userName || userObj?.user_name || '').trim();
              const coverUrl = toHttpUrl(
                obj.coverUrl ||
                obj.webpCoverUrl ||
                (Array.isArray(obj.coverUrls) ? obj.coverUrls[0]?.url : '') ||
                (Array.isArray(obj.cover_thumbnail_urls) ? obj.cover_thumbnail_urls[0]?.url : '') ||
                ''
              );
              const duration = Number(obj.duration || 0);

              if (!streamUrl && !photoId && imgList.length === 0) return null;
              return { streamUrl, photoId, caption, author, coverUrl, duration, imgList };
            };

            // 1. Collect candidates from Vue 2 / Vue 3 component instances on bestVideo / activeRoot (unwrapping Vue 3 Ref .value)
            const vueCandidates = [];
            const seenKsKeys = new Set();
            const collectVueKuaishou = (rootObj, depth = 0, seen = new Set()) => {
              if (!rootObj || typeof rootObj !== 'object' || depth > 5 || seen.has(rootObj)) return;
              seen.add(rootObj);
              if (Array.isArray(rootObj)) {
                for (let i = 0; i < Math.min(rootObj.length, 25); i++) {
                  collectVueKuaishou(rootObj[i], depth + 1, seen);
                }
                return;
              }
              const direct = extractKuaishouPhoto(rootObj);
              if (direct && (direct.streamUrl || direct.imgList.length > 0)) {
                const kKey = (direct.photoId || '') + '|' + (direct.streamUrl || '') + '|' + (direct.caption || '').slice(0, 15);
                if (!seenKsKeys.has(kKey)) {
                  seenKsKeys.add(kKey);
                  vueCandidates.push(direct);
                }
              }
              const subKeys = [
                'value', '_value', 'photo', 'video', 'item', 'currentPhoto', 'activePhoto',
                'feed', 'data', 'videoData', 'detail', 'photoInfo', 'rawPhoto', 'list', 'feeds',
              ];
              for (const k of subKeys) {
                if (rootObj[k] && typeof rootObj[k] === 'object') {
                  collectVueKuaishou(rootObj[k], depth + 1, seen);
                }
              }
            };

            if (bestVideo || activeRoot !== document) {
              walkVueComponents(bestVideo || activeRoot, (compObj) => {
                collectVueKuaishou(compObj);
                if (urlTargetId && vueCandidates.some(c => c.photoId === urlTargetId)) {
                  return true;
                }
                return false;
              });
            }

            // 2. Inspect merged Apollo & Vue candidates (covers unlogged-in 精彩推荐 /brilliant, /new-reco, /search/video, /profile/..., /short-video/...)
            const stripQ = (u) => (u || '').split('?')[0];
            const activeCoverUrls = new Set();
            const activeCoverFileKeys = new Set();
            const registerCoverSignal = (u) => {
              const clean = toHttpUrl(u);
              if (!clean) return;
              activeCoverUrls.add(stripQ(clean));
              const fk = extractUrlFileKey(clean);
              if (fk) activeCoverFileKeys.add(fk);
            };
            if (bestVideo?.poster) registerCoverSignal(bestVideo.poster);
            if (activeRoot && activeRoot.querySelectorAll) {
              for (const im of Array.from(activeRoot.querySelectorAll('img'))) {
                const s = im.getAttribute('src') || '';
                if (s && !s.includes('avatar')) registerCoverSignal(s);
              }
            }
            const activeDomText = ((activeRoot !== document ? activeRoot : document.body)?.innerText || '').replace(/\\s+/g, ' ').trim();
            const domCaptionEl = (activeRoot || document).querySelector(
              '.video-info-title, .caption-container, .kwai-player-title, .photo-caption, .video-caption, [class*="caption"]'
            );
            const domCaptionText = domCaptionEl?.textContent?.trim() || '';
            const activeVideoDurMs = bestVideo && bestVideo.duration > 0 ? bestVideo.duration * 1000 : 0;

            const allKsCandidates = [];
            const scoreKsCandidate = (cand, isFromVue) => {
              if (!cand || (!cand.streamUrl && (!cand.imgList || cand.imgList.length === 0))) return;
              let score = isFromVue ? 1500 : 10;
              if (urlTargetId && cand.photoId) {
                if (cand.photoId === urlTargetId) score += 12000;
                else score -= 8000;
              }
              if (result.videoUrl && cand.streamUrl) {
                if (stripQ(cand.streamUrl) === stripQ(result.videoUrl)) score += 9000;
                else {
                  const fkA = extractUrlFileKey(cand.streamUrl);
                  const fkB = extractUrlFileKey(result.videoUrl);
                  if (fkA && fkA === fkB) score += 8500;
                }
              }
              if (cand.coverUrl) {
                const coverKey = extractUrlFileKey(cand.coverUrl);
                if (activeCoverUrls.has(stripQ(cand.coverUrl)) || (coverKey && activeCoverFileKeys.has(coverKey))) {
                  score += 6500;
                }
              }
              const cleanCap = cand.caption.replace(/\\s+/g, ' ').trim();
              if (cleanCap && domCaptionText && (domCaptionText.includes(cleanCap.slice(0, 12)) || cleanCap.includes(domCaptionText.slice(0, 12)))) {
                score += 6000;
              } else if (cleanCap.length >= 6 && activeDomText.includes(cleanCap.slice(0, 14))) {
                score += 4000;
              }
              if (activeVideoDurMs > 0 && cand.duration > 0 && Math.abs(cand.duration - activeVideoDurMs) < 1200) {
                score += 2000;
              }
              allKsCandidates.push({ cand, score });
            };

            for (const vc of vueCandidates) {
              scoreKsCandidate(vc, true);
            }
            for (const key of Object.keys(apolloRaw)) {
              const rawEntry = apolloRaw[key];
              if (!rawEntry || typeof rawEntry !== 'object') continue;
              const cand = extractKuaishouPhoto(rawEntry);
              if (cand) scoreKsCandidate(cand, false);
            }

            let matchedKs = null;
            if (allKsCandidates.length > 0) {
              allKsCandidates.sort((a, b) => b.score - a.score);
              matchedKs = allKsCandidates[0].cand;
              for (let i = 1; i < allKsCandidates.length; i++) {
                const otherStream = allKsCandidates[i].cand.streamUrl;
                if (otherStream && otherStream !== matchedKs.streamUrl) {
                  addInactiveUrl(otherStream);
                }
              }
            }

            if (matchedKs) {
              if (!result.videoUrl && matchedKs.streamUrl) {
                result.videoUrl = matchedKs.streamUrl;
                addMediaHint(extractUrlFileKey(matchedKs.streamUrl));
              }
              if (matchedKs.caption && !isGenericPageTitle(matchedKs.caption)) {
                result.title = matchedKs.caption.slice(0, 80);
              }
              if (matchedKs.author) {
                result.author = matchedKs.author.replace(/^@/, '');
              }
              if (matchedKs.coverUrl && !result.coverUrl) {
                result.coverUrl = matchedKs.coverUrl;
              }
              if (matchedKs.photoId) {
                result.activeMediaId = matchedKs.photoId;
                addMediaHint(matchedKs.photoId);
                result.canonicalUrl = 'https://www.kuaishou.com/short-video/' + matchedKs.photoId;
              }
              if (matchedKs.imgList?.length > 0 && result.imageUrls.length === 0) {
                result.imageUrls.push(...matchedKs.imgList);
                if (!result.videoUrl) result.isImagePost = true;
              }
            }

            if (domCaptionText && !isGenericPageTitle(domCaptionText) && !result.title) {
              result.title = domCaptionText.slice(0, 80);
            }
            if (!result.author) {
              const ksAuthorEl = (activeRoot || document).querySelector(
                '.profile-user-name, .user-name, .author-name, [class*="user-name"]'
              );
              if (ksAuthorEl && ksAuthorEl.textContent?.trim()) {
                result.author = ksAuthorEl.textContent.trim().replace(/^@/, '');
              }
            }

            const ksImgs = Array.from((activeRoot || document).querySelectorAll(
              '.atlas-preview img, .swiper-slide:not(.swiper-slide-duplicate) img[src*="yximgs.com"], .swiper-slide:not(.swiper-slide-duplicate) img[src*="kwimgs.com"]'
            ))
              .map(img => img.getAttribute('src') || '')
              .filter(Boolean);
            if (ksImgs.length > 0 && result.imageUrls.length === 0) {
              result.imageUrls.push(...ksImgs);
              if (!result.videoUrl) result.isImagePost = true;
            }
            if (result.videoUrl) {
              result.qualityLabel = '快手高清无水印直链';
            }
          } else if (platform === 'youtube') {
            const moviePlayer = document.getElementById('movie_player') || document.getElementById('shorts-player');
            const playerResp =
              (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function' ? moviePlayer.getPlayerResponse() : null) ||
              window.ytInitialPlayerResponse;
            const respVideoId = playerResp?.videoDetails?.videoId || '';
            const isRespCurrent = !urlTargetId || !respVideoId || respVideoId === urlTargetId;

            if (isRespCurrent && playerResp?.videoDetails) {
              if (playerResp.videoDetails.title) result.title = playerResp.videoDetails.title;
              if (playerResp.videoDetails.author) result.author = playerResp.videoDetails.author;
              if (respVideoId) {
                result.activeMediaId = respVideoId;
                addMediaHint(respVideoId);
                result.coverUrl = 'https://i.ytimg.com/vi/' + respVideoId + '/maxresdefault.jpg';
                result.canonicalUrl = 'https://www.youtube.com/watch?v=' + respVideoId;
              }
            } else if (urlTargetId) {
              result.activeMediaId = urlTargetId;
              addMediaHint(urlTargetId);
              result.coverUrl = 'https://i.ytimg.com/vi/' + urlTargetId + '/maxresdefault.jpg';
              result.canonicalUrl = 'https://www.youtube.com/watch?v=' + urlTargetId;
            }
            if (isRespCurrent) {
              const formats = playerResp?.streamingData?.formats || [];
              if (Array.isArray(formats) && formats.length > 0) {
                const bestFmt = formats.find(f => f.url && f.mimeType?.includes('mp4')) || formats.find(f => f.url);
                if (bestFmt?.url) {
                  result.videoUrl = bestFmt.url;
                  result.qualityLabel = 'YouTube 直链流 (' + (bestFmt.qualityLabel || 'HD') + ')';
                }
              }
              const adaptive = playerResp?.streamingData?.adaptiveFormats || [];
              if (Array.isArray(adaptive) && adaptive.length > 0) {
                const bestAudio = adaptive.find(f => f.url && f.mimeType?.startsWith('audio/'));
                if (bestAudio?.url) {
                  result.audioUrl = bestAudio.url;
                }
              }
            }
          }

          return result;
        } catch (err) {
          return { title: document.title || '' };
        }
      })()
    `;
  }

  private emitProgress(task: MediaDownloadTask): void {
    const payload = { ...task };
    if (this.mainWindow && !this.mainWindow.isDestroyed() && typeof this.mainWindow.webContents?.send === 'function') {
      this.mainWindow.webContents.send('media:downloadProgress', payload);
    }
  }

  /**
   * Start a single-item manual media download (video / audio / high-res images).
   */
  public async startMediaDownload(request: MediaDownloadRequest): Promise<MediaDownloadTask> {
    if (!request || typeof request !== 'object' || Array.isArray(request)) {
      throw new Error('严禁批量请求：仅支持单次手动解析下载');
    }

    const now = Date.now();
    if (now - this.lastManualTriggerAt < this.minManualIntervalMs) {
      throw new Error('操作过于频繁，请稍后再试（防风控单次触发保护）');
    }
    this.lastManualTriggerAt = now;

    const configuredDir = this.storageManager?.getSettings?.()?.downloadDir;
    if (configuredDir && typeof configuredDir === 'string' && configuredDir !== this.downloadDir) {
      this.downloadDir = configuredDir;
    }
    if (!fs.existsSync(this.downloadDir)) {
      fs.mkdirSync(this.downloadDir, { recursive: true });
    }

    let sniffed = request.sniffedInfo;
    // Reject stale sniffedInfo from another page/pane: re-sniff live if pageUrl no longer matches the target view
    if (sniffed) {
      const stale =
        (sniffed.paneId && request.paneId && sniffed.paneId !== request.paneId) ||
        (Date.now() - (sniffed.sniffTimestamp || 0) > 5 * 60 * 1000);
      if (stale) sniffed = undefined;
    }
    const freshSniffed = sniffed || (await this.sniffCurrentMedia(request.paneId));
    const platform = request.platform || freshSniffed.platform;
    const type: MediaDownloadType = request.type || 'video';
    const safeTitle = sanitizeFilename(`${PLATFORM_CONFIGS[platform]?.name || platform}_${freshSniffed.title}`, 72);
    const taskId = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const controller = new AbortController();

    const task: MediaDownloadTask = {
      taskId,
      platform,
      title: freshSniffed.title,
      type,
      engine: request.preferredEngine || freshSniffed.engineRecommended || 'engine-a',
      status: 'downloading',
      percent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      statusText: '正在准备解析与下载...',
      outputDir: this.downloadDir,
      createdAt: Date.now(),
    };

    this.activeTaskControllers.set(taskId, { controller, task });
    this.emitProgress(task);

    let outcomeTask: MediaDownloadTask = task;
    try {
      throwIfAborted(controller.signal);
      const cookieHeader = await this.getCookieHeaderForPlatform(platform);
      const headers: Record<string, string> = {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: PLATFORM_REFERERS[platform] || freshSniffed.pageUrl || 'https://www.bilibili.com/',
      };
      if (cookieHeader) headers.Cookie = cookieHeader;

      if (type === 'images') {
        outcomeTask = await this.executeImagesDownload(task, freshSniffed, safeTitle, headers, controller.signal);
      } else if (type === 'audio') {
        outcomeTask = await this.executeAudioDownload(task, freshSniffed, safeTitle, headers, controller.signal);
      } else {
        outcomeTask = await this.executeVideoDownload(task, freshSniffed, safeTitle, headers, controller.signal);
      }
      return outcomeTask;
    } catch (err: any) {
      if (isCancelledError(err) || controller.signal.aborted) {
        task.status = 'cancelled';
        task.statusText = '已取消下载';
      } else {
        task.status = 'error';
        task.error = err?.message || '下载解析失败';
        task.statusText = `下载失败: ${task.error}`;
      }
      this.emitProgress(task);
      outcomeTask = task;
      return task;
    } finally {
      this.activeTaskControllers.delete(taskId);
      const histId = this.historyRecordIdByTask.get(taskId);
      this.historyRecordIdByTask.delete(taskId);
      this.recordDownloadHistory(outcomeTask, freshSniffed, histId);
    }
  }

  private recordDownloadHistory(task: MediaDownloadTask, sniffed: SniffedMediaInfo, overrideId?: string): void {
    try {
      if (!this.storageManager?.upsertDownloadHistory) return;
      if (task.status !== 'completed' && task.status !== 'error' && task.status !== 'cancelled') return;
      let sizeBytes: number | undefined;
      try {
        if (task.savedFiles && task.savedFiles.length > 0) {
          sizeBytes = task.savedFiles.reduce((sum, p) => sum + (fs.existsSync(p) ? fs.statSync(p).size : 0), 0);
        } else if (task.outputPath && fs.existsSync(task.outputPath) && fs.statSync(task.outputPath).isFile()) {
          sizeBytes = fs.statSync(task.outputPath).size;
        }
      } catch {}
      const record: DownloadHistoryRecord = {
        id: overrideId || task.taskId,
        title: task.title || sniffed.title,
        platform: task.platform,
        type: task.type,
        engine: task.engine,
        status: task.status,
        percent: task.percent,
        statusText: task.statusText,
        error: task.error,
        outputPath: task.outputPath,
        outputDir: task.outputDir,
        savedFiles: task.savedFiles,
        sizeBytes,
        createdAt: task.createdAt,
        finishedAt: Date.now(),
        pageUrl: sniffed.pageUrl,
        videoUrl: sniffed.videoUrl,
        audioUrl: sniffed.audioUrl,
        imageUrls: sniffed.imageUrls,
        isImagePost: sniffed.isImagePost,
        author: sniffed.author,
      };
      this.storageManager.upsertDownloadHistory(record);
    } catch {}
  }

  public getDownloadHistory(): DownloadHistoryRecord[] {
    try {
      return this.storageManager?.getDownloadHistory ? this.storageManager.getDownloadHistory() : [];
    } catch {
      return [];
    }
  }

  public clearDownloadHistory(): void {
    try { this.storageManager?.clearDownloadHistory?.(); } catch {}
  }

  public removeDownloadHistoryItem(id: string): boolean {
    try { return Boolean(this.storageManager?.removeDownloadHistoryItem?.(id)); } catch { return false; }
  }

  public async retryDownload(historyId: string): Promise<MediaDownloadTask> {
    const rec = this.storageManager?.getDownloadHistoryRecord?.(historyId);
    if (!rec) throw new Error('未找到该条下载记录');
    const sniffed: SniffedMediaInfo = {
      platform: rec.platform,
      paneId: 'history',
      paneLabel: '下载历史重试',
      pageUrl: rec.pageUrl || PLATFORM_CONFIGS[rec.platform]?.homeUrl || '',
      title: rec.title,
      author: rec.author,
      hasVideo: Boolean(rec.videoUrl),
      hasAudio: Boolean(rec.audioUrl || rec.videoUrl),
      hasImages: Boolean(rec.imageUrls && rec.imageUrls.length > 0),
      isImagePost: Boolean(rec.isImagePost),
      videoUrl: rec.videoUrl,
      audioUrl: rec.audioUrl,
      imageUrls: rec.imageUrls || [],
      engineRecommended: rec.engine,
      sniffTimestamp: Date.now(), // retry uses stored stream URLs directly
    };
    // Track historyRecordId replacement after task starts; peek controller map via request side-channel
    const taskPromise = this.startMediaDownload({
      platform: rec.platform,
      type: rec.type,
      preferredEngine: rec.engine,
      sniffedInfo: sniffed,
    });
    // Map the most recently registered taskId (created synchronously before first await in startMediaDownload? No, sniffed is provided so synchronous until cookie fetch)
    const newestKey = Array.from(this.activeTaskControllers.keys()).pop();
    if (newestKey) this.historyRecordIdByTask.set(newestKey, historyId);
    return taskPromise;
  }

  public async openDownloadedFile(filePath?: string): Promise<boolean> {
    try {
      if (!filePath || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
        if (filePath) await this.openDownloadFolder(filePath);
        return false;
      }
      const err = await shell.openPath(filePath);
      return !err;
    } catch {
      return false;
    }
  }

  private isUrlRoughlySamePage(a: string, b: string): boolean {
    try {
      const u1 = new URL(a), u2 = new URL(b);
      if (u1.origin !== u2.origin || u1.pathname !== u2.pathname) return false;
      for (const k of ['modal_id', 'photoId', 'bvid', 'v', 'noteId', 'p']) {
        if (u1.searchParams.get(k) !== u2.searchParams.get(k)) return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  private async executeImagesDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    headers: Record<string, string>,
    signal: AbortSignal
  ): Promise<MediaDownloadTask> {
    const urls = sniffed.imageUrls && sniffed.imageUrls.length > 0
      ? sniffed.imageUrls
      : sniffed.coverUrl
      ? [sniffed.coverUrl]
      : [];

    if (urls.length === 0) {
      throw new Error('当前页面未检测到可保存的高清图文原图');
    }

    task.engine = 'engine-a';
    const targetFolder = urls.length > 1 ? path.join(this.downloadDir, `${safeTitle}_图集`) : this.downloadDir;
    if (!fs.existsSync(targetFolder)) fs.mkdirSync(targetFolder, { recursive: true });

    const savedFiles: string[] = [];
    const errors: string[] = [];
    let completed = 0;
    // Limited concurrency (3) with per-image graceful fallback to un-normalized URL
    const queue = urls.map((u, idx) => ({ u, idx }));
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length > 0) {
        throwIfAborted(signal);
        const item = queue.shift();
        if (!item) break;
        const { u, idx } = item;
        const norm = normalizeHighResImageUrl(u, task.platform);
        const candidates = norm && norm !== u ? [norm, u] : [u];
        let lastErr: Error | null = null;
        let savedOk = false;
        for (const cand of candidates) {
          try {
            throwIfAborted(signal);
            const ext = this.guessImageExtension(cand);
            const fileName = urls.length > 1
              ? `${safeTitle}_${String(idx + 1).padStart(2, '0')}${ext}`
              : `${safeTitle}${ext}`;
            const destPath = path.join(targetFolder, fileName);
            const res = await downloadFile(cand, destPath, {
              headers,
              signal,
              expectedKind: 'image',
              timeoutMs: 20000,
            });
            savedFiles.push(res.finalPath);
            savedOk = true;
            break;
          } catch (e: any) {
            if (isCancelledError(e)) throw e;
            lastErr = e;
          }
        }
        if (!savedOk && lastErr) errors.push(`第 ${idx + 1} 张: ${lastErr.message}`);
        completed++;
        task.percent = Math.round((completed / urls.length) * 100);
        task.statusText = `正在保存高清原图 (${completed}/${urls.length})...`;
        this.emitProgress(task);
      }
    });

    await Promise.all(workers);
    if (savedFiles.length === 0) {
      throw new Error(errors[0] || '图片保存失败');
    }

    task.status = 'completed';
    task.percent = 100;
    task.savedFiles = savedFiles.sort();
    task.outputPath = task.savedFiles[0];
    task.outputDir = targetFolder;
    task.statusText = errors.length > 0
      ? `已保存 ${savedFiles.length}/${urls.length} 张原图（${errors.length} 张失败）`
      : `已成功保存 ${savedFiles.length} 张高清无水印原图`;
    this.emitProgress(task);
    return task;
  }

  private async executeAudioDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    headers: Record<string, string>,
    signal: AbortSignal
  ): Promise<MediaDownloadTask> {
    const binStatus = this.getBinaryStatus();

    if (!requestEngineAllowsA(task.engine) && binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
      try {
        return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'audio', binStatus, signal);
      } catch (ytdlpErr) {
        if (isCancelledError(ytdlpErr)) throw ytdlpErr;
        if (!sniffed.audioUrl && !(sniffed.videoUrl && !isSeparatedDashStream(sniffed.videoUrl, task.platform))) {
          throw ytdlpErr;
        }
        task.engine = 'engine-a';
      }
    }

    const directAudioUrl = sniffed.audioUrl;
    const usableVideoForAudio =
      sniffed.videoUrl && !isSeparatedDashStream(sniffed.videoUrl, task.platform) && !/\.m3u8(\?|$)/i.test(sniffed.videoUrl)
        ? sniffed.videoUrl
        : undefined;

    if ((directAudioUrl || usableVideoForAudio) && requestEngineAllowsA(task.engine)) {
      task.engine = 'engine-a';
      const sourceUrl = directAudioUrl || usableVideoForAudio!;
      const reserved: string[] = [];

      try {
        if (binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
          const tempInput = path.join(os.tmpdir(), `trivideo-audio-src-${task.taskId}.tmp`);
          const finalMp3 = this.reserveOutputPath(this.downloadDir, safeTitle, '.mp3');
          reserved.push(finalMp3);
          try {
            task.statusText = '正在下载音频源流 (引擎 A)...';
            this.emitProgress(task);

            await downloadFile(sourceUrl, tempInput, {
              headers, signal, expectedKind: 'audio', timeoutMs: 30000,
              onProgress: (transferred, total) => {
                task.transferredBytes = transferred;
                task.totalBytes = total;
                task.percent = total > 0 ? Math.min(85, Math.round((transferred / total) * 85)) : 50;
                task.statusText = `正在下载音频流 (${task.percent}%)...`;
                this.emitProgress(task);
              },
            });

            task.status = 'merging';
            task.percent = 90;
            task.statusText = '正在使用 FFmpeg 提取高音质 MP3...';
            this.emitProgress(task);

            try {
              await this.runSubprocess(binStatus.ffmpegPath, [
                '-y', '-i', tempInput, '-vn', '-acodec', 'libmp3lame', '-q:a', '2', finalMp3,
              ], signal, task.taskId);
              task.status = 'completed';
              task.percent = 100;
              task.outputPath = finalMp3;
              task.statusText = '纯音频提取完成 (.mp3)';
              this.emitProgress(task);
              return task;
            } catch (ffErr: any) {
              if (isCancelledError(ffErr) || signal.aborted) throw ffErr;
              if (fs.existsSync(tempInput) && fs.statSync(tempInput).size > 0) {
                const fallbackExt = sourceUrl.toLowerCase().includes('.mp3') ? '.mp3' : '.m4a';
                const fallbackAudio = this.reserveOutputPath(this.downloadDir, safeTitle, fallbackExt);
                reserved.push(fallbackAudio);
                fs.copyFileSync(tempInput, fallbackAudio);
                task.status = 'completed';
                task.percent = 100;
                task.outputPath = fallbackAudio;
                task.statusText = `音频保存完成 (${fallbackExt})`;
                this.emitProgress(task);
                return task;
              }
              throw new Error('FFmpeg 音频转换失败');
            }
          } finally {
            try { if (fs.existsSync(tempInput)) fs.unlinkSync(tempInput); } catch {}
          }
        } else {
          const ext = sourceUrl.toLowerCase().includes('.mp3') ? '.mp3' : '.m4a';
          const finalAudio = this.reserveOutputPath(this.downloadDir, safeTitle, ext);
          reserved.push(finalAudio);
          task.statusText = `正在直接提取原声流 (${ext})...`;
          this.emitProgress(task);

          await downloadFile(sourceUrl, finalAudio, {
            headers, signal, expectedKind: 'audio', timeoutMs: 30000,
            onProgress: (transferred, total) => {
              task.transferredBytes = transferred;
              task.totalBytes = total;
              task.percent = total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 60;
              task.statusText = `正在保存原声音频 (${task.percent}%)...`;
              this.emitProgress(task);
            },
          });

          task.status = 'completed';
          task.percent = 100;
          task.outputPath = finalAudio;
          task.statusText = `音频保存完成 (${ext})`;
          this.emitProgress(task);
          return task;
        }
      } catch (engineAErr: any) {
        if (isCancelledError(engineAErr) || signal.aborted) throw engineAErr;
        if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
          return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'audio', binStatus, signal);
        }
        throw engineAErr;
      } finally {
        this.releaseReservedPaths(reserved);
      }
    }

    if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
      return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'audio', binStatus, signal);
    }

    throw new Error('未捕获到直接音频流，且本地 bin 目录未检测到 yt-dlp，请先播放视频或点击配置组件');
  }

  private async executeVideoDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    headers: Record<string, string>,
    signal: AbortSignal
  ): Promise<MediaDownloadTask> {
    const binStatus = this.getBinaryStatus();
    const reserved: string[] = [];

    try {
      if (!requestEngineAllowsA(task.engine) && binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
        try {
          return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus, signal);
        } catch (ytdlpErr) {
          if (isCancelledError(ytdlpErr)) throw ytdlpErr;
          if (sniffed.videoUrl && !isSeparatedDashStream(sniffed.videoUrl, task.platform)) {
            task.engine = 'engine-a';
          } else {
            throw ytdlpErr;
          }
        }
      }

      const isSeparatedDash = Boolean(sniffed.videoUrl && isSeparatedDashStream(sniffed.videoUrl, task.platform));
      const ffmpegBrokenNote: string[] = [];

      if (isSeparatedDash && requestEngineAllowsA(task.engine)) {
        if (sniffed.videoUrl && sniffed.audioUrl && binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
          task.engine = 'engine-a';
          const tmpVideo = path.join(os.tmpdir(), `trivideo-v-${task.taskId}.m4s`);
          const tmpAudio = path.join(os.tmpdir(), `trivideo-a-${task.taskId}.m4s`);
          const finalMp4 = this.reserveOutputPath(this.downloadDir, safeTitle, '.mp4');
          reserved.push(finalMp4);

          try {
            task.statusText = '正在下载高清视频轨 (1/2)...';
            this.emitProgress(task);
            await downloadFile(sniffed.videoUrl, tmpVideo, {
              headers, signal, expectedKind: 'video',
              onProgress: (transferred, total) => {
                task.transferredBytes = transferred;
                task.totalBytes = total;
                task.percent = total > 0 ? Math.round((transferred / total) * 60) : 30;
                task.statusText = `正在下载高清视频轨 (${task.percent}%)...`;
                this.emitProgress(task);
              },
            });

            task.statusText = '正在下载高音质音频轨 (2/2)...';
            this.emitProgress(task);
            await downloadFile(sniffed.audioUrl, tmpAudio, {
              headers, signal, expectedKind: 'audio',
              onProgress: (transferred, total) => {
                task.percent = total > 0 ? 60 + Math.round((transferred / total) * 28) : 75;
                task.statusText = `正在下载高音质音频轨 (${task.percent}%)...`;
                this.emitProgress(task);
              },
            });

            task.status = 'merging';
            task.percent = 92;
            task.statusText = '正在使用本地 FFmpeg 无损合并音视频...';
            this.emitProgress(task);

            await this.runSubprocess(binStatus.ffmpegPath, [
              '-y', '-i', tmpVideo, '-i', tmpAudio, '-c', 'copy', finalMp4,
            ], signal, task.taskId);

            task.status = 'completed';
            task.percent = 100;
            task.outputPath = finalMp4;
            task.statusText = '高清无水印视频合并完成 (.mp4)';
            this.emitProgress(task);
            return task;
          } catch (mergeErr: any) {
            if (isCancelledError(mergeErr) || signal.aborted) throw mergeErr;
            ffmpegBrokenNote.push('FFmpeg 合并失败');
            // Clean failed merge output so downstream fallback doesn't mistake a half-written file for success
            try { if (fs.existsSync(finalMp4)) fs.unlinkSync(finalMp4); } catch {}
          } finally {
            try { if (fs.existsSync(tmpVideo)) fs.unlinkSync(tmpVideo); } catch {}
            try { if (fs.existsSync(tmpAudio)) fs.unlinkSync(tmpAudio); } catch {}
          }
        } else {
          ffmpegBrokenNote.push('未检测到 FFmpeg');
        }

        // Fallback priority: Engine B page-level yt-dlp FIRST (keeps best quality with ffmpeg when present),
        // progressive MP4 only when yt-dlp is unavailable. Never silently claim high quality if progressive is low-res.
        if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
          try {
            return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus, signal);
          } catch (ytdlpErr: any) {
            if (isCancelledError(ytdlpErr) || signal.aborted) throw ytdlpErr;
            ffmpegBrokenNote.push('yt-dlp 解析失败');
          }
        }

        if (task.platform === 'bilibili') {
          const progressiveMp4 = await this.tryFetchBilibiliProgressiveMp4(sniffed.platform, sniffed.pageUrl);
          throwIfAborted(signal);
          if (progressiveMp4) {
            sniffed = { ...sniffed, videoUrl: progressiveMp4 };
            task.statusText = '提示：当前为较低码率兼容流（安装 FFmpeg 可合并原画画质），正在下载...';
          } else {
            throw new Error(
              `当前为音视频分离 DASH 流，${ffmpegBrokenNote.join('、')}，且无法获取兼容 MP4 直链。请点击「配置 bin/」安装 FFmpeg / yt-dlp。`
            );
          }
        } else {
          throw new Error(
            `当前视频为音视频分离流，${ffmpegBrokenNote.join('、')}。请点击「配置 bin/」安装 yt-dlp / FFmpeg 后重试`
          );
        }
      }

      if (sniffed.videoUrl && !isSeparatedDashStream(sniffed.videoUrl, task.platform) && requestEngineAllowsA(task.engine)) {
        task.engine = 'engine-a';
        const finalMp4 = this.reserveOutputPath(this.downloadDir, safeTitle, '.mp4');
        reserved.push(finalMp4);
        const cleanVideoUrl = normalizeWatermarkFreeVideoUrl(sniffed.videoUrl, task.platform);

        try {
          if (/\.m3u8(\?|$)/i.test(cleanVideoUrl)) {
            await this.downloadM3u8Stream(cleanVideoUrl, finalMp4, headers, binStatus, task, signal);
          } else {
            task.statusText = '正在通过引擎 A 下载无水印原片...';
            this.emitProgress(task);

            await downloadFile(cleanVideoUrl, finalMp4, {
              headers, signal, expectedKind: 'video', timeoutMs: 45000,
              onProgress: (transferred, total) => {
                task.transferredBytes = transferred;
                task.totalBytes = total;
                task.percent = total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 50;
                task.statusText = `正在下载无水印视频 (${task.percent}%)...`;
                this.emitProgress(task);
              },
            });
          }

          task.status = 'completed';
          task.percent = 100;
          task.outputPath = finalMp4;
          task.statusText = '无水印视频下载完成 (.mp4)';
          this.emitProgress(task);
          return task;
        } catch (engineAErr: any) {
          if (isCancelledError(engineAErr) || signal.aborted) throw engineAErr;
          if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
            return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus, signal);
          }
          throw engineAErr;
        }
      }

      if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
        return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus, signal);
      }

      throw new Error('当前页面需要通过引擎 A 播放嗅探或引擎 B (yt-dlp) 解析，请先点击视频播放或配置本地 bin/ 工具');
    } finally {
      this.releaseReservedPaths(reserved);
    }
  }

  private async downloadM3u8Stream(
    m3u8Url: string,
    destPath: string,
    headers: Record<string, string>,
    binStatus: BinaryToolStatus,
    task: MediaDownloadTask,
    signal: AbortSignal
  ): Promise<void> {
    if (binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
      try {
        task.statusText = '正在通过 FFmpeg 抓取并合成 HLS (.m3u8) 视频流...';
        task.percent = 30;
        this.emitProgress(task);
        const headerLines = Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n') + '\r\n';
        await this.runSubprocess(binStatus.ffmpegPath, [
          '-y', '-headers', headerLines, '-i', m3u8Url, '-c', 'copy', destPath,
        ], signal, task.taskId);
        return;
      } catch (e: any) {
        if (isCancelledError(e) || signal.aborted) throw e;
      }
    }

    task.statusText = '正在解析 HLS (.m3u8) 分片列表...';
    this.emitProgress(task);
    let playlistText = await fetchText(m3u8Url, headers, signal);
    let basePlaylistUrl = m3u8Url;

    if (playlistText.includes('#EXT-X-STREAM-INF')) {
      const lines = playlistText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const variantUrls = lines.filter((l) => !l.startsWith('#'));
      if (variantUrls.length > 0) {
        const chosenVariant = variantUrls[variantUrls.length - 1];
        basePlaylistUrl = new URL(chosenVariant, m3u8Url).toString();
        playlistText = await fetchText(basePlaylistUrl, headers, signal);
      }
    }

    const segmentUrls = playlistText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((seg) => new URL(seg, basePlaylistUrl).toString());

    if (segmentUrls.length === 0) {
      throw new Error('HLS (.m3u8) 列表未包含有效媒体分片');
    }

    const tmpCombined = `${destPath}.${task.taskId}.ts.part`;
    if (fs.existsSync(tmpCombined)) {
      try { fs.unlinkSync(tmpCombined); } catch {}
    }
    const fd = fs.openSync(tmpCombined, 'w');

    try {
      for (let i = 0; i < segmentUrls.length; i++) {
        throwIfAborted(signal);
        const segTmp = `${destPath}.${task.taskId}.seg-${i}.tmp`;
        try {
          await downloadFile(segmentUrls[i], segTmp, { headers, signal, expectedKind: 'video', timeoutMs: 20000 });
          const buf = fs.readFileSync(segTmp);
          fs.writeSync(fd, buf);
        } finally {
          if (fs.existsSync(segTmp)) {
            try { fs.unlinkSync(segTmp); } catch {}
          }
        }
        task.percent = Math.min(99, Math.round(((i + 1) / segmentUrls.length) * 100));
        task.statusText = `正在下载并合并 HLS 视频分片 (${i + 1}/${segmentUrls.length})...`;
        this.emitProgress(task);
      }
    } finally {
      try { fs.closeSync(fd); } catch {}
    }

    try {
      if (fs.existsSync(destPath)) fs.unlinkSync(destPath);
      fs.renameSync(tmpCombined, destPath);
    } catch (err) {
      try { if (fs.existsSync(tmpCombined)) fs.unlinkSync(tmpCombined); } catch {}
      throw err;
    }
  }

  private async tryFetchBilibiliProgressiveMp4(platform: PlatformId, expectedPageUrl?: string): Promise<string | null> {
    const view = this.platformManager.getPlatformView(platform);
    if (!view || view.webContents.isDestroyed()) return null;
    const extractBv = (u?: string) => (u || '').match(/BV[0-9a-zA-Z]{6,}/i)?.[0]?.toLowerCase() || '';
    const expectedBv = extractBv(expectedPageUrl);
    const liveBv = extractBv(view.webContents.getURL());
    if (expectedBv && liveBv && expectedBv !== liveBv) {
      return null; // Refuse to fetch progressive MP4 of a different video after SPA navigation
    }
    try {
      const mp4Url = await view.webContents.executeJavaScript(`
        (async () => {
          try {
            const state = window.__INITIAL_STATE__;
            const sp = new URLSearchParams(location.search || '');
            const currentP = parseInt(sp.get('p') || '1', 10) || 1;
            const bvid =
              sp.get('bvid') ||
              location.pathname.match(/\\/video\\/(BV[0-9a-zA-Z]+)/i)?.[1] ||
              state?.bvid ||
              state?.videoData?.bvid;
            if (!bvid) return null;
            const isStateMatching = state?.bvid === bvid || state?.videoData?.bvid === bvid;
            let cid = isStateMatching
              ? (state?.videoData?.pages?.[currentP - 1]?.cid || state?.cid || state?.videoData?.cid)
              : null;
            if (!cid) {
              const viewResp = await fetch(
                'https://api.bilibili.com/x/web-interface/view?bvid=' + encodeURIComponent(bvid),
                { credentials: 'include' }
              );
              const viewJson = await viewResp.json();
              cid = viewJson?.data?.pages?.[currentP - 1]?.cid || viewJson?.data?.cid || null;
            }
            if (!cid) return null;
            const resp = await fetch(
              'https://api.bilibili.com/x/player/playurl?bvid=' + encodeURIComponent(bvid) +
              '&cid=' + encodeURIComponent(cid) + '&qn=80&fnval=1&platform=html5&high_quality=1',
              { credentials: 'include' }
            );
            const json = await resp.json();
            return json?.data?.durl?.[0]?.url || null;
          } catch {
            return null;
          }
        })()
      `);
      return typeof mp4Url === 'string' && mp4Url.startsWith('http') ? mp4Url : null;
    } catch {
      return null;
    }
  }

  private async executeYtdlpDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    mode: 'video' | 'audio',
    binStatus: BinaryToolStatus,
    signal: AbortSignal,
    retriedWithoutFfmpeg: boolean = false
  ): Promise<MediaDownloadTask> {
    throwIfAborted(signal);
    if (!binStatus.ytdlpPath) throw new Error('未检测到本地 yt-dlp 可执行文件');

    task.engine = 'engine-b';
    task.statusText = '正在导出当前会话 Cookie 并启动引擎 B (yt-dlp)...';
    this.emitProgress(task);

    const cookieFilePath = await this.exportTempCookieFile(task.platform);
    const ext = mode === 'audio' ? (binStatus.ffmpegAvailable ? 'mp3' : 'm4a') : 'mp4';
    const outputTemplate = path.join(this.downloadDir, `${safeTitle}-${task.taskId}.%(ext)s`);
    const expectedOutputPath = path.join(this.downloadDir, `${safeTitle}-${task.taskId}.${ext}`);
    const finalTarget = this.reserveOutputPath(this.downloadDir, safeTitle, `.${ext}`);

    const args: string[] = [
      '--no-playlist', '--no-warnings', '--newline',
      '--user-agent', DEFAULT_USER_AGENT,
      '--referer', PLATFORM_REFERERS[task.platform] || sniffed.pageUrl,
      '-o', outputTemplate,
    ];

    if (cookieFilePath) args.push('--cookies', cookieFilePath);
    if (binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
      args.push('--ffmpeg-location', path.dirname(binStatus.ffmpegPath));
    }

    if (mode === 'audio') {
      if (binStatus.ffmpegAvailable) args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
      else args.push('-f', 'bestaudio[ext=m4a]/bestaudio');
    } else {
      if (binStatus.ffmpegAvailable) {
        args.push('-f', 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best', '--merge-output-format', 'mp4');
      } else {
        args.push('-f', 'best[ext=mp4]/best');
      }
    }

    args.push(sniffed.pageUrl);

    try {
      await this.processManager.run(binStatus.ytdlpPath, args, {
        taskId: task.taskId,
        signal,
        timeoutMs: 30 * 60 * 1000,
        onStdout: (line) => {
          if (signal.aborted) return;
          const match = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
          if (match) {
            const pct = Math.min(99, Math.round(parseFloat(match[1])));
            if (pct !== task.percent) {
              task.percent = pct;
              task.statusText = `引擎 B (yt-dlp) 正在下载 (${pct}%)...`;
              this.emitProgress(task);
            }
          } else if (line.includes('[Merger]') || line.includes('[ExtractAudio]')) {
            if (task.status !== 'merging') {
              task.status = 'merging';
              task.percent = 95;
              task.statusText = '正在调用 FFmpeg 合并处理...';
              this.emitProgress(task);
            }
          }
        },
      });

      throwIfAborted(signal);
      let producedPath = expectedOutputPath;
      if (!fs.existsSync(producedPath)) {
        const prefix = `${safeTitle}-${task.taskId}.`;
        const matchFile = fs
          .readdirSync(this.downloadDir)
          .find((f) => f.startsWith(prefix) && !f.endsWith('.part') && !f.endsWith('.ytdl') && !f.includes('.temp.'));
        if (matchFile) producedPath = path.join(this.downloadDir, matchFile);
      }

      let finalOutput = producedPath;
      if (fs.existsSync(producedPath)) {
        if (producedPath !== finalTarget) {
          if (fs.existsSync(finalTarget)) fs.unlinkSync(finalTarget);
          fs.renameSync(producedPath, finalTarget);
        }
        finalOutput = finalTarget;
      } else {
        // Fallback: never report a directory as an output file
        throw new Error('yt-dlp 完成退出但未找到生成的媒体文件');
      }

      task.status = 'completed';
      task.percent = 100;
      task.outputPath = finalOutput;
      task.statusText = mode === 'audio' ? '音频提取完成 (引擎 B)' : '高清无水印视频下载完成 (引擎 B)';
      this.emitProgress(task);
      return task;
    } catch (err: any) {
      if (isCancelledError(err) || signal.aborted) throw new DownloadCancelledErrorLocal();
      // Only retry without ffmpeg when failure plausibly stems from ffmpeg invocation (not network/404)
      if (binStatus.ffmpegAvailable && !retriedWithoutFfmpeg) {
        return await this.executeYtdlpDownload(
          task, sniffed, safeTitle, mode,
          { ...binStatus, ffmpegAvailable: false, ffmpegPath: null },
          signal,
          true
        );
      }
      throw err;
    } finally {
      this.releaseReservedPaths([finalTarget]);
      if (cookieFilePath && fs.existsSync(cookieFilePath)) {
        try { fs.unlinkSync(cookieFilePath); } catch {}
      }
    }
  }

  private async getCookieHeaderForPlatform(platform: PlatformId): Promise<string> {
    try {
      const ses = this.sessionManager.getSession(platform);
      if (!ses || !ses.cookies || typeof ses.cookies.get !== 'function') return '';
      const domainMap: Record<PlatformId, string> = {
        douyin: '.douyin.com',
        bilibili: '.bilibili.com',
        xiaohongshu: '.xiaohongshu.com',
        youtube: '.youtube.com',
        kuaishou: '.kuaishou.com',
      };
      const cookies = await ses.cookies.get({ domain: domainMap[platform] });
      const list = cookies && cookies.length > 0 ? cookies : await ses.cookies.get({});
      return list.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return '';
    }
  }

  private async exportTempCookieFile(platform: PlatformId): Promise<string | null> {
    try {
      const ses = this.sessionManager.getSession(platform);
      if (!ses || !ses.cookies || typeof ses.cookies.get !== 'function') return null;
      const domainMap: Record<PlatformId, string> = {
        douyin: '.douyin.com',
        bilibili: '.bilibili.com',
        xiaohongshu: '.xiaohongshu.com',
        youtube: '.youtube.com',
        kuaishou: '.kuaishou.com',
      };
      // Only export cookies relevant to this platform + its media CDNs, never unrelated cookies
      const allowedSuffixes = [
        domainMap[platform],
        ...(platform === 'bilibili' ? ['.bilivideo.com', '.hdslb.com'] : []),
        ...(platform === 'douyin' ? ['.douyinvod.com', '.douyinpic.com', '.bytevcloudcdn.com', '.zjcdn.com'] : []),
        ...(platform === 'xiaohongshu' ? ['.xhscdn.com'] : []),
        ...(platform === 'youtube' ? ['.googlevideo.com'] : []),
        ...(platform === 'kuaishou' ? ['.kwimgs.com', '.kwaicdn.com', '.yximgs.com'] : []),
      ];
      const all = await ses.cookies.get({});
      const cookies = all.filter((c) => {
        const d = (c.domain || '').toLowerCase();
        return allowedSuffixes.some((s) => d === s.slice(1) || d.endsWith(s));
      });
      if (!cookies || cookies.length === 0) return null;

      const userDataDir = (app && typeof app.getPath === 'function' && app.getPath('userData')) || os.tmpdir();
      const cookieDir = path.join(userDataDir, 'temp-cookies');
      fs.mkdirSync(cookieDir, { recursive: true });
      const content = formatNetscapeCookieFile(cookies);
      const tmpPath = path.join(cookieDir, `trivideo-cookies-${platform}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.txt`);
      fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode: 0o600 });
      return tmpPath;
    } catch {
      return null;
    }
  }

  private guessImageExtension(url: string): string {
    const lower = url.toLowerCase();
    if (lower.includes('.png') || lower.includes('format/png')) return '.png';
    if (lower.includes('.webp')) return '.webp';
    return '.jpg';
  }

  private runSubprocess(exePath: string, args: string[], signal?: AbortSignal, taskId?: string): Promise<void> {
    return this.processManager.run(exePath, args, { signal, taskId });
  }

  private downloadFileWithRedirects(
    url: string,
    destPath: string,
    headers: Record<string, string>,
    onProgress?: (transferred: number, total: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    return downloadFile(url, destPath, { headers, onProgress, signal }).then(() => undefined);
  }

  public async openDownloadFolder(targetPath?: string): Promise<void> {
    try {
      if (!fs.existsSync(this.downloadDir)) fs.mkdirSync(this.downloadDir, { recursive: true });
      if (targetPath && fs.existsSync(targetPath)) {
        const stat = fs.statSync(targetPath);
        if (stat.isFile()) {
          shell.showItemInFolder(targetPath);
          return;
        }
        await shell.openPath(targetPath);
        return;
      }
      await shell.openPath(this.downloadDir);
    } catch (err) {
      console.error('[MediaDownloader] Failed to open download folder:', err);
    }
  }
}

class DownloadCancelledErrorLocal extends Error {
  public readonly code = 'DOWNLOAD_CANCELLED';
  constructor() { super('下载已取消'); this.name = 'DownloadCancelledError'; }
}

function requestEngineAllowsA(engine: MediaEngineType): boolean {
  return engine !== 'engine-b';
}
