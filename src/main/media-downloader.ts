/**
 * ============================================================================
 * ⚠️ [PRIVATE-DEV LOCAL ONLY MODULE]
 * 本模块仅存在于本地 `private-dev` 分支，用于个人本地单次媒体嗅探与无水印保存。
 * 严禁包含任何批量抓取、自动轮询或后台高频爬虫逻辑，严禁推送到远程 GitHub 仓库。
 * ============================================================================
 */

import { app, BrowserWindow, shell, Session } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as https from 'https';
import * as http from 'http';
import { spawn, spawnSync } from 'child_process';
import { PlatformManager } from './platform-manager';
import { SessionManager } from './session-manager';
import { PLATFORM_CONFIGS } from './platform-config';
import {
  PlatformId,
  MediaDownloadType,
  MediaEngineType,
  SniffedMediaInfo,
  BinaryToolStatus,
  MediaDownloadTask,
  MediaDownloadRequest,
} from '../types';

export interface SniffedStreamRecord {
  url: string;
  kind: 'video' | 'audio' | 'image';
  contentType: string;
  contentLength: number;
  timestamp: number;
  pageUrl?: string;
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
  } else if (platform === 'xiaohongshu') {
    // If raw originVideoKey is passed, build direct CDN URL
    if (!cleaned.startsWith('http://') && !cleaned.startsWith('https://')) {
      return `https://sns-video-bd.xhscdn.com/${cleaned.replace(/^\/+/, '')}`;
    }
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
        return `https://ci.xiaohongshu.com/${matchKey[1]}?imageView2/2/w/format/png`;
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
    if (cleaned.includes('yximgs.com/')) {
      cleaned = cleaned.replace(/\?clientCacheKey=.*$/i, '');
    }
  }

  return cleaned;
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
    lowerUrl.includes('.wasm')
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

  // 4. Direct Video streams
  if (
    lowerType.startsWith('video/') ||
    lowerType.includes('mpegurl') ||
    /\.(mp4|flv|m3u8|webm)(\?|$)/i.test(lowerUrl) ||
    lowerUrl.includes('douyinvod.com') ||
    lowerUrl.includes('sns-video-bd.xhscdn.com') ||
    lowerUrl.includes('sns-video-al.xhscdn.com') ||
    lowerUrl.includes('sns-video-hw.xhscdn.com') ||
    lowerUrl.includes('sns-video-qc.xhscdn.com') ||
    lowerUrl.includes('/aweme/v1/play') ||
    (platform === 'kuaishou' && lowerUrl.includes('yximgs.com') && lowerUrl.includes('.mp4'))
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
    if (platform === 'kuaishou' && lowerUrl.includes('yximgs.com') && lowerUrl.includes('atlas')) {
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

  constructor(
    mainWindow: BrowserWindow,
    platformManager: PlatformManager,
    sessionManager: SessionManager,
    options?: {
      binDir?: string;
      downloadDir?: string;
      minManualIntervalMs?: number;
    }
  ) {
    this.mainWindow = mainWindow;
    this.platformManager = platformManager;
    this.sessionManager = sessionManager;
    this.binDir = options?.binDir || path.join(process.cwd(), 'bin');
    this.downloadDir = options?.downloadDir || path.join(process.cwd(), 'downloads');
    this.minManualIntervalMs = options?.minManualIntervalMs ?? 300;

    this.initPassiveNetworkSniffers();
  }

  private initPassiveNetworkSniffers(): void {
    const platforms = Object.keys(PLATFORM_CONFIGS) as PlatformId[];
    for (const p of platforms) {
      this.sniffedStreams.set(p, []);
      try {
        const ses = this.sessionManager.getSession(p);
        this.attachSessionSniffer(p, ses);
      } catch {
        // Ignore if session is mocked in unit tests
      }
    }
  }

  public attachSessionSniffer(platform: PlatformId, ses: Session): void {
    if (!ses || !ses.webRequest || typeof ses.webRequest.onResponseStarted !== 'function') {
      return;
    }

    ses.webRequest.onResponseStarted((details) => {
      try {
        const url = details.url;
        const headers = details.responseHeaders || {};
        const ctRaw = headers['content-type'] || headers['Content-Type'] || [];
        const clRaw = headers['content-length'] || headers['Content-Length'] || [];
        const contentType = Array.isArray(ctRaw) ? ctRaw[0] || '' : String(ctRaw || '');
        const contentLength = parseInt(Array.isArray(clRaw) ? clRaw[0] || '0' : String(clRaw || '0'), 10) || 0;

        const kind = classifyNetworkMediaUrl(url, contentType, contentLength, platform);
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
          contentLength,
          timestamp: Date.now(),
          pageUrl: currentPageUrl,
        });
      } catch {
        // Passive listener must never throw
      }
    });
  }

  public recordSniffedStream(platform: PlatformId, record: SniffedStreamRecord): void {
    let list = this.sniffedStreams.get(platform);
    if (!list) {
      list = [];
      this.sniffedStreams.set(platform, list);
    }
    // Deduplicate by URL
    const existingIdx = list.findIndex((item) => item.url === record.url);
    if (existingIdx !== -1) {
      list.splice(existingIdx, 1);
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
      return stat.isFile() && stat.size > 0;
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
  public async installBinaries(): Promise<{ success: boolean; message: string; status: BinaryToolStatus }> {
    try {
      if (!fs.existsSync(this.binDir)) {
        fs.mkdirSync(this.binDir, { recursive: true });
      }

      const readmePath = path.join(this.binDir, 'README.txt');
      if (!fs.existsSync(readmePath)) {
        fs.writeFileSync(
          readmePath,
          [
            'TriVideo 本地媒体解析工具目录 (bin/)',
            '====================================',
            '将以下第三方命令行工具放入此目录即可激活「引擎 B (yt-dlp + FFmpeg 子进程兜底合并)」：',
            '1. yt-dlp.exe  (https://github.com/yt-dlp/yt-dlp/releases)',
            '2. ffmpeg.exe  (https://github.com/BtbN/FFmpeg-Builds/releases)',
            '',
            '提示：此目录已被 .gitignore 忽略，仅在本地 private-dev 分支自用。',
          ].join('\r\n'),
          'utf-8'
        );
      }

      const currentStatus = this.getBinaryStatus();
      if (currentStatus.ytdlpAvailable && currentStatus.ffmpegAvailable) {
        return {
          success: true,
          message: 'yt-dlp 与 ffmpeg 均已就绪',
          status: currentStatus,
        };
      }

      const isWin = process.platform === 'win32';
      const ytdlpFile = isWin ? 'yt-dlp.exe' : 'yt-dlp';
      const targetYtdlp = path.join(this.binDir, ytdlpFile);

      if (!currentStatus.ytdlpAvailable) {
        const downloadUrl = isWin
          ? 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe'
          : 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp';

        await this.downloadFileWithRedirects(downloadUrl, targetYtdlp, {
          'User-Agent': DEFAULT_USER_AGENT,
        });

        if (!isWin && fs.existsSync(targetYtdlp)) {
          fs.chmodSync(targetYtdlp, 0o755);
        }
      }

      const updatedStatus = this.getBinaryStatus();
      if (updatedStatus.ytdlpAvailable && !updatedStatus.ffmpegAvailable) {
        return {
          success: true,
          message: '已自动下载 yt-dlp 到 bin/ 目录；如需 DASH 音轨合成请将 ffmpeg.exe 放入 bin/ 目录',
          status: updatedStatus,
        };
      }

      return {
        success: updatedStatus.ytdlpAvailable,
        message: updatedStatus.ytdlpAvailable
          ? '本地 bin/ 解析组件配置成功'
          : '未能自动下载组件，请手动将 yt-dlp.exe 与 ffmpeg.exe 放入 bin/ 目录',
        status: updatedStatus,
      };
    } catch (err: any) {
      const fallbackStatus = this.getBinaryStatus();
      return {
        success: false,
        message: `自动下载受阻 (${err?.message || '网络超时'})，已为您创建本地 bin/ 目录，请手动放入 yt-dlp.exe / ffmpeg.exe`,
        status: fallbackStatus,
      };
    }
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
      const latestPassiveVideo = passiveList.find((r) => r.kind === 'video')?.url;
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
    const pageUrl = wc.getURL() || config.homeUrl;
    const pageTitle = wc.getTitle() || config.name;

    // Prefer passive network records captured on the current pageUrl to avoid cross-post contamination
    const pageMatchedPassive = passiveList.filter((r) => !r.pageUrl || r.pageUrl === pageUrl);
    const effectivePassive = pageMatchedPassive.length > 0 ? pageMatchedPassive : passiveList;
    const latestPassiveVideo = effectivePassive.find((r) => r.kind === 'video')?.url;
    const latestPassiveAudio = effectivePassive.find((r) => r.kind === 'audio')?.url;
    const passiveImages = effectivePassive.filter((r) => r.kind === 'image').map((r) => r.url);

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
    } = {};

    try {
      const execPromise = Promise.resolve(wc.executeJavaScript(this.buildDomExtractionScript(platform)));
      const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500));
      domInfo = (await Promise.race([execPromise, timeoutPromise])) || {};
    } catch {
      domInfo = {};
    }

    // If current DOM explicitly identifies an image post without video, do not attach stale passive video URLs
    const rawVideoUrl = domInfo.videoUrl || (domInfo.isImagePost ? '' : latestPassiveVideo || '');
    const videoUrl = rawVideoUrl ? normalizeWatermarkFreeVideoUrl(rawVideoUrl, platform) : undefined;
    const audioUrl = domInfo.audioUrl || (domInfo.isImagePost ? undefined : latestPassiveAudio) || undefined;

    // Use current post's DOM gallery images when present; only fall back to passive network images when DOM list is empty
    const rawCandidateImages =
      domInfo.imageUrls && domInfo.imageUrls.length > 0 ? domInfo.imageUrls : passiveImages;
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
      domInfo.isImagePost ||
      (combinedImages.length > 0 && !videoUrl && ['xiaohongshu', 'douyin', 'kuaishou', 'bilibili'].includes(platform))
    );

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
      .replace(/\s*[-_|]\s*(哔哩哔哩|bilibili|抖音|小红书|YouTube|快手).*$/i, '')
      .trim() || `${config.name}作品`;

    return {
      platform,
      paneId: resolved.paneId,
      paneLabel,
      pageUrl,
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
          };

          // Generic metadata
          const ogTitle = document.querySelector('meta[property="og:title"]')?.getAttribute('content');
          if (ogTitle) result.title = ogTitle;
          const ogImg = document.querySelector('meta[property="og:image"]')?.getAttribute('content');
          if (ogImg) result.coverUrl = ogImg;

          const getDirectHttpSrc = (v) => {
            if (!v) return '';
            const sources = Array.from(v.querySelectorAll('source')).map(s => s.src).filter(Boolean);
            return sources.find(s => s.startsWith('http')) ||
              ((v.currentSrc && v.currentSrc.startsWith('http')) ? v.currentSrc : '') ||
              ((v.src && v.src.startsWith('http')) ? v.src : '');
          };

          // Helper to find the active / largest visible <video> element on page
          const findBestVideoElement = () => {
            const videos = Array.from(document.querySelectorAll('video'));
            if (videos.length === 0) return null;
            let best = null;
            let bestScore = -1;
            for (const v of videos) {
              const rect = v.getBoundingClientRect();
              const inViewport = window.innerHeight > 0 && window.innerWidth > 0 &&
                rect.bottom > 0 && rect.top < window.innerHeight && rect.width > 100 && rect.height > 100;
              let score = 0;
              if (v.closest && v.closest('[data-e2e="feed-active-video"], .swiper-slide-active, .active-video')) {
                score += 2000;
              }
              if (!v.paused && v.readyState >= 2) score += 1000;
              if (v.currentTime > 0 && v.readyState >= 1) score += 400;
              if (inViewport) score += 500 + (rect.width * rect.height) / 1000;
              const directSrc = getDirectHttpSrc(v);
              if (directSrc) score += 300;
              if (score > bestScore) {
                bestScore = score;
                best = v;
              }
            }
            return best || videos[0];
          };

          const bestVideo = findBestVideoElement();
          if (bestVideo) {
            const directSrc = getDirectHttpSrc(bestVideo);
            if (directSrc) {
              result.videoUrl = directSrc;
            }
            if (!result.coverUrl && bestVideo.poster) {
              result.coverUrl = bestVideo.poster;
            }
          }

          // Platform-specific deep state inspection
          if (platform === 'bilibili') {
            const playinfo = window.__playinfo__;
            const initState = window.__INITIAL_STATE__;
            const domTitle = document.querySelector('h1.video-title, .video-title')?.textContent?.trim();
            if (initState?.videoData?.title) {
              result.title = initState.videoData.title;
            } else if (domTitle) {
              result.title = domTitle;
            }
            if (initState?.videoData?.owner?.name) {
              result.author = initState.videoData.owner.name;
            }
            if (initState?.videoData?.pic) {
              result.coverUrl = initState.videoData.pic;
            }
            if (playinfo?.data?.dash) {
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
            } else if (playinfo?.data?.durl?.length > 0) {
              result.videoUrl = playinfo.data.durl[0].url || result.videoUrl;
              result.qualityLabel = 'B站 MP4 直链流';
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
            const state = window.__INITIAL_STATE__;
            const noteMap = state?.note?.noteDetailMap || {};
            let activeNote = null;
            for (const key of Object.keys(noteMap)) {
              const entry = noteMap[key];
              const candidate = entry?.note?.value || entry?.note || entry?.value?.note;
              if (key && candidate) {
                activeNote = candidate;
                if (location.pathname.includes(key)) break;
              }
            }
            if (activeNote) {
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
              } else {
                const h264 = activeNote.video?.media?.stream?.h264;
                if (Array.isArray(h264) && h264.length > 0 && h264[0].masterUrl) {
                  result.videoUrl = h264[0].masterUrl;
                  result.qualityLabel = '小红书高清视频流';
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
                if (activeNote.type !== 'video' && !originKey) {
                  result.isImagePost = true;
                }
              }
            }
            // DOM fallback for Xiaohongshu carousel images & title
            const descEl = document.querySelector('#detail-title, .title, .note-content .title');
            if (descEl && descEl.textContent?.trim()) {
              result.title = descEl.textContent.trim();
            }
            const xhsSlideImgs = Array.from(document.querySelectorAll(
              '.swiper-slide:not(.swiper-slide-duplicate) img, .note-slider-img, .media-container img'
            ))
              .map(img => img.getAttribute('src') || '')
              .filter(u => u && !u.includes('avatar'));
            if (xhsSlideImgs.length > 0) {
              result.imageUrls.push(...xhsSlideImgs);
              if (!result.videoUrl) result.isImagePost = true;
            }
          } else if (platform === 'douyin') {
            // Scope to active feed slide if inside Douyin vertical feed swiper
            const activeRoot = document.querySelector('[data-e2e="feed-active-video"]') || document;
            const activeVideoEl = activeRoot !== document ? activeRoot.querySelector('video') : null;
            if (activeVideoEl) {
              const activeDirectSrc = getDirectHttpSrc(activeVideoEl);
              if (activeDirectSrc) result.videoUrl = activeDirectSrc;
            }
            const titleEl = activeRoot.querySelector('[data-e2e="video-desc"], .video-info-detail .title, .arnSiSbK') ||
              document.querySelector('[data-e2e="video-desc"], .video-info-detail .title, .arnSiSbK');
            if (titleEl && titleEl.textContent?.trim()) {
              result.title = titleEl.textContent.trim().slice(0, 80);
            }
            const authorEl = activeRoot.querySelector('[data-e2e="video-author-name"], [data-e2e="user-title"]') ||
              document.querySelector('[data-e2e="video-author-name"], [data-e2e="user-title"]');
            if (authorEl && authorEl.textContent?.trim()) {
              result.author = authorEl.textContent.trim();
            }
            // Douyin图文作品检测
            const dyImgs = Array.from(activeRoot.querySelectorAll(
              '[data-e2e="aweme-images"] img, .focusPanel img, .swiper-slide:not(.swiper-slide-duplicate) img[src*="douyinpic.com"]'
            ))
              .map(img => img.getAttribute('src') || '')
              .filter(u => u && !u.includes('avatar') && !u.includes('100x100'));
            if (dyImgs.length > 0) {
              result.imageUrls.push(...dyImgs);
              if (location.pathname.includes('/note/') || !result.videoUrl) {
                result.isImagePost = true;
              }
            }
            if (result.videoUrl) {
              result.qualityLabel = '抖音高清无水印原片流';
            }
          } else if (platform === 'kuaishou') {
            const ksTitle = document.querySelector('.video-info-title, .caption-container, .kwai-player-title');
            if (ksTitle && ksTitle.textContent?.trim()) {
              result.title = ksTitle.textContent.trim().slice(0, 80);
            }
            const ksImgs = Array.from(document.querySelectorAll(
              '.atlas-preview img, .swiper-slide:not(.swiper-slide-duplicate) img[src*="yximgs.com"]'
            ))
              .map(img => img.getAttribute('src') || '')
              .filter(Boolean);
            if (ksImgs.length > 0) {
              result.imageUrls.push(...ksImgs);
              if (!result.videoUrl) result.isImagePost = true;
            }
            if (result.videoUrl) {
              result.qualityLabel = '快手高清无水印直链';
            }
          } else if (platform === 'youtube') {
            const moviePlayer = document.getElementById('movie_player');
            const playerResp = (moviePlayer && typeof moviePlayer.getPlayerResponse === 'function' ? moviePlayer.getPlayerResponse() : null) ||
              window.ytInitialPlayerResponse;
            if (playerResp?.videoDetails) {
              if (playerResp.videoDetails.title) result.title = playerResp.videoDetails.title;
              if (playerResp.videoDetails.author) result.author = playerResp.videoDetails.author;
              if (playerResp.videoDetails.videoId) {
                result.coverUrl = 'https://i.ytimg.com/vi/' + playerResp.videoDetails.videoId + '/maxresdefault.jpg';
              }
            }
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

          return result;
        } catch (err) {
          return { title: document.title || '' };
        }
      })()
    `;
  }

  private emitProgress(task: MediaDownloadTask): void {
    if (this.mainWindow && !this.mainWindow.isDestroyed() && typeof this.mainWindow.webContents?.send === 'function') {
      this.mainWindow.webContents.send('media:downloadProgress', { ...task });
    }
  }

  /**
   * Start a single-item manual media download (video / audio / high-res images).
   * Strictly enforces single manual trigger and anti-scraping guard.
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

    if (!fs.existsSync(this.downloadDir)) {
      fs.mkdirSync(this.downloadDir, { recursive: true });
    }

    const sniffed = request.sniffedInfo || (await this.sniffCurrentMedia(request.paneId));
    const platform = request.platform || sniffed.platform;
    const type: MediaDownloadType = request.type || 'video';
    const safeTitle = sanitizeFilename(`${PLATFORM_CONFIGS[platform]?.name || platform}_${sniffed.title}`);
    const taskId = `dl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;

    const task: MediaDownloadTask = {
      taskId,
      platform,
      title: sniffed.title,
      type,
      engine: request.preferredEngine || sniffed.engineRecommended || 'engine-a',
      status: 'downloading',
      percent: 0,
      transferredBytes: 0,
      totalBytes: 0,
      statusText: '正在准备解析与下载...',
      outputDir: this.downloadDir,
      createdAt: Date.now(),
    };

    this.emitProgress(task);

    try {
      const cookieHeader = await this.getCookieHeaderForPlatform(platform);
      const headers: Record<string, string> = {
        'User-Agent': DEFAULT_USER_AGENT,
        Referer: PLATFORM_REFERERS[platform] || sniffed.pageUrl || 'https://www.bilibili.com/',
      };
      if (cookieHeader) {
        headers.Cookie = cookieHeader;
      }

      if (type === 'images') {
        return await this.executeImagesDownload(task, sniffed, safeTitle, headers);
      }

      if (type === 'audio') {
        return await this.executeAudioDownload(task, sniffed, safeTitle, headers);
      }

      return await this.executeVideoDownload(task, sniffed, safeTitle, headers);
    } catch (err: any) {
      task.status = 'error';
      task.error = err?.message || '下载解析失败';
      task.statusText = `下载失败: ${task.error}`;
      this.emitProgress(task);
      return task;
    }
  }

  private async executeImagesDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    headers: Record<string, string>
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
    if (!fs.existsSync(targetFolder)) {
      fs.mkdirSync(targetFolder, { recursive: true });
    }

    const savedFiles: string[] = [];
    for (let i = 0; i < urls.length; i++) {
      const imgUrl = normalizeHighResImageUrl(urls[i], task.platform);
      const ext = this.guessImageExtension(imgUrl);
      const fileName = urls.length > 1
        ? `${safeTitle}_${String(i + 1).padStart(2, '0')}${ext}`
        : `${safeTitle}${ext}`;
      const destPath = path.join(targetFolder, fileName);

      task.statusText = `正在保存高清无水印原图 (${i + 1}/${urls.length})...`;
      task.percent = Math.round((i / urls.length) * 100);
      this.emitProgress(task);

      await this.downloadFileWithRedirects(imgUrl, destPath, headers);
      savedFiles.push(destPath);
    }

    task.status = 'completed';
    task.percent = 100;
    task.savedFiles = savedFiles;
    task.outputPath = savedFiles[0];
    task.outputDir = targetFolder;
    task.statusText = `已成功保存 ${savedFiles.length} 张高清无水印原图`;
    this.emitProgress(task);
    return task;
  }

  private async executeAudioDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    headers: Record<string, string>
  ): Promise<MediaDownloadTask> {
    const binStatus = this.getBinaryStatus();

    // Respect explicit Engine B selection when yt-dlp is available
    if (!requestEngineAllowsA(task.engine) && binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
      return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'audio', binStatus);
    }

    const directAudioUrl = sniffed.audioUrl;
    // Never use a video-only separated DASH track (.m4s or mime=video) as an audio source
    const usableVideoForAudio =
      sniffed.videoUrl && !isSeparatedDashStream(sniffed.videoUrl, task.platform) && !/\.m3u8(\?|$)/i.test(sniffed.videoUrl)
        ? sniffed.videoUrl
        : undefined;

    // 1. Engine A: Direct audio stream or progressive video stream with optional ffmpeg conversion
    if ((directAudioUrl || usableVideoForAudio) && requestEngineAllowsA(task.engine)) {
      task.engine = 'engine-a';
      const sourceUrl = directAudioUrl || usableVideoForAudio!;

      try {
        if (binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
          const tempInput = path.join(os.tmpdir(), `trivideo-audio-src-${Date.now()}.tmp`);
          const finalMp3 = path.join(this.downloadDir, `${safeTitle}.mp3`);
          try {
            task.statusText = '正在下载音频源流 (引擎 A)...';
            this.emitProgress(task);

            await this.downloadFileWithRedirects(sourceUrl, tempInput, headers, (transferred, total) => {
              task.transferredBytes = transferred;
              task.totalBytes = total;
              task.percent = total > 0 ? Math.min(85, Math.round((transferred / total) * 85)) : 50;
              task.statusText = `正在下载音频流 (${task.percent}%)...`;
              this.emitProgress(task);
            });

            task.status = 'merging';
            task.percent = 90;
            task.statusText = '正在使用 FFmpeg 提取高音质 MP3...';
            this.emitProgress(task);

            try {
              await this.runSubprocess(binStatus.ffmpegPath, [
                '-y',
                '-i',
                tempInput,
                '-vn',
                '-acodec',
                'libmp3lame',
                '-q:a',
                '2',
                finalMp3,
              ]);

              task.status = 'completed';
              task.percent = 100;
              task.outputPath = finalMp3;
              task.statusText = '纯音频提取完成 (.mp3)';
              this.emitProgress(task);
              return task;
            } catch {
              // Graceful fallback if ffmpeg binary is corrupted or lacks libmp3lame: preserve downloaded stream as .m4a
              if (fs.existsSync(tempInput) && fs.statSync(tempInput).size > 0) {
                const fallbackExt = sourceUrl.toLowerCase().includes('.mp3') ? '.mp3' : '.m4a';
                const fallbackAudio = path.join(this.downloadDir, `${safeTitle}${fallbackExt}`);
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
            if (fs.existsSync(tempInput)) {
              try { fs.unlinkSync(tempInput); } catch {}
            }
          }
        } else {
          // Direct save as .m4a when ffmpeg is not installed
          const ext = sourceUrl.toLowerCase().includes('.mp3') ? '.mp3' : '.m4a';
          const finalAudio = path.join(this.downloadDir, `${safeTitle}${ext}`);
          task.statusText = `正在直接提取原声流 (${ext})...`;
          this.emitProgress(task);

          await this.downloadFileWithRedirects(sourceUrl, finalAudio, headers, (transferred, total) => {
            task.transferredBytes = transferred;
            task.totalBytes = total;
            task.percent = total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 60;
            task.statusText = `正在保存原声音频 (${task.percent}%)...`;
            this.emitProgress(task);
          });

          task.status = 'completed';
          task.percent = 100;
          task.outputPath = finalAudio;
          task.statusText = `音频保存完成 (${ext})`;
          this.emitProgress(task);
          return task;
        }
      } catch (engineAErr) {
        // Automatic fallback to Engine B (yt-dlp) if Engine A stream fails and yt-dlp is available
        if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
          return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'audio', binStatus);
        }
        throw engineAErr;
      }
    }

    // 2. Engine B fallback: yt-dlp audio extraction
    if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
      return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'audio', binStatus);
    }

    throw new Error('未捕获到直接音频流，且本地 bin/ 目录未检测到 yt-dlp，请先播放视频或点击配置组件');
  }

  private async executeVideoDownload(
    task: MediaDownloadTask,
    sniffed: SniffedMediaInfo,
    safeTitle: string,
    headers: Record<string, string>
  ): Promise<MediaDownloadTask> {
    const binStatus = this.getBinaryStatus();

    // Respect explicit Engine B selection when yt-dlp is available
    if (!requestEngineAllowsA(task.engine) && binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
      return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus);
    }

    const isSeparatedDash = Boolean(
      sniffed.videoUrl && isSeparatedDashStream(sniffed.videoUrl, task.platform)
    );

    // Case 1: Separated DASH video (.m4s or adaptive video-only) + audio track
    if (isSeparatedDash && requestEngineAllowsA(task.engine)) {
      let mergedSuccessfully = false;
      let ffmpegFailed = false;

      if (sniffed.videoUrl && sniffed.audioUrl && binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
        task.engine = 'engine-a';
        const tmpVideo = path.join(os.tmpdir(), `trivideo-v-${Date.now()}.m4s`);
        const tmpAudio = path.join(os.tmpdir(), `trivideo-a-${Date.now()}.m4s`);
        const finalMp4 = path.join(this.downloadDir, `${safeTitle}.mp4`);

        try {
          task.statusText = '正在下载无水印高清视频轨 (1/2)...';
          this.emitProgress(task);
          await this.downloadFileWithRedirects(sniffed.videoUrl, tmpVideo, headers, (transferred, total) => {
            task.transferredBytes = transferred;
            task.totalBytes = total;
            task.percent = total > 0 ? Math.round((transferred / total) * 65) : 35;
            task.statusText = `正在下载高清视频轨 (${task.percent}%)...`;
            this.emitProgress(task);
          });

          task.statusText = '正在下载高音质音频轨 (2/2)...';
          this.emitProgress(task);
          await this.downloadFileWithRedirects(sniffed.audioUrl, tmpAudio, headers, (transferred, total) => {
            task.percent = total > 0 ? 65 + Math.round((transferred / total) * 20) : 75;
            task.statusText = `正在下载高音质音频轨 (${task.percent}%)...`;
            this.emitProgress(task);
          });

          task.status = 'merging';
          task.percent = 90;
          task.statusText = '正在使用本地 FFmpeg 静默合并音视频...';
          this.emitProgress(task);

          await this.runSubprocess(binStatus.ffmpegPath, [
            '-y',
            '-i',
            tmpVideo,
            '-i',
            tmpAudio,
            '-c',
            'copy',
            finalMp4,
          ]);

          mergedSuccessfully = true;
          task.status = 'completed';
          task.percent = 100;
          task.outputPath = finalMp4;
          task.statusText = '高清无水印视频合并完成 (.mp4)';
          this.emitProgress(task);
          return task;
        } catch {
          ffmpegFailed = true;
        } finally {
          if (fs.existsSync(tmpVideo)) {
            try { fs.unlinkSync(tmpVideo); } catch {}
          }
          if (fs.existsSync(tmpAudio)) {
            try { fs.unlinkSync(tmpAudio); } catch {}
          }
        }
      }

      if (!mergedSuccessfully) {
        // Fallback A for Bilibili: fetch progressive HTML5 MP4 stream with combined audio+video
        if (task.platform === 'bilibili') {
          const progressiveMp4 = await this.tryFetchBilibiliProgressiveMp4(sniffed.platform);
          if (progressiveMp4) {
            sniffed = { ...sniffed, videoUrl: progressiveMp4 };
          } else if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
            const effectiveBin = ffmpegFailed
              ? { ...binStatus, ffmpegAvailable: false, ffmpegPath: null }
              : binStatus;
            return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', effectiveBin);
          } else {
            throw new Error('当前为 B站音视频分离 DASH 流，需配置本地 FFmpeg 或 yt-dlp 才能合成有声 MP4（请点击「配置 bin/」）');
          }
        } else if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
          const effectiveBin = ffmpegFailed
            ? { ...binStatus, ffmpegAvailable: false, ffmpegPath: null }
            : binStatus;
          return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', effectiveBin);
        } else {
          throw new Error('当前视频为音视频分离 DASH 流，请点击「配置 bin/」安装 yt-dlp / FFmpeg 后再下载');
        }
      }
    }

    // Case 2: Engine A Direct Progressive or HLS (.m3u8) Video Stream
    if (sniffed.videoUrl && !isSeparatedDashStream(sniffed.videoUrl, task.platform) && requestEngineAllowsA(task.engine)) {
      task.engine = 'engine-a';
      const finalMp4 = path.join(this.downloadDir, `${safeTitle}.mp4`);
      const cleanVideoUrl = normalizeWatermarkFreeVideoUrl(sniffed.videoUrl, task.platform);

      try {
        if (/\.m3u8(\?|$)/i.test(cleanVideoUrl)) {
          await this.downloadM3u8Stream(cleanVideoUrl, finalMp4, headers, binStatus, task);
        } else {
          task.statusText = '正在通过引擎 A 下载无水印原片...';
          this.emitProgress(task);

          await this.downloadFileWithRedirects(cleanVideoUrl, finalMp4, headers, (transferred, total) => {
            task.transferredBytes = transferred;
            task.totalBytes = total;
            task.percent = total > 0 ? Math.min(99, Math.round((transferred / total) * 100)) : 50;
            task.statusText = `正在下载无水印视频 (${task.percent}%)...`;
            this.emitProgress(task);
          });
        }

        task.status = 'completed';
        task.percent = 100;
        task.outputPath = finalMp4;
        task.statusText = '无水印视频下载完成 (.mp4)';
        this.emitProgress(task);
        return task;
      } catch (engineAErr) {
        if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
          return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus);
        }
        throw engineAErr;
      }
    }

    // Case 3: Engine B (Local yt-dlp + FFmpeg subprocess with WebView cookies)
    if (binStatus.ytdlpAvailable && binStatus.ytdlpPath) {
      return await this.executeYtdlpDownload(task, sniffed, safeTitle, 'video', binStatus);
    }

    throw new Error('当前页面需要通过引擎 A 播放嗅探或引擎 B (yt-dlp) 解析，请先点击视频播放或配置本地 bin/ 工具');
  }

  /**
   * Download and assemble an HLS (.m3u8) stream into a local video file using FFmpeg or native segment concatenation.
   */
  private async downloadM3u8Stream(
    m3u8Url: string,
    destPath: string,
    headers: Record<string, string>,
    binStatus: BinaryToolStatus,
    task: MediaDownloadTask
  ): Promise<void> {
    if (binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
      try {
        task.statusText = '正在通过 FFmpeg 抓取并合成 HLS (.m3u8) 视频流...';
        task.percent = 30;
        this.emitProgress(task);
        const headerLines = Object.entries(headers)
          .map(([k, v]) => `${k}: ${v}`)
          .join('\r\n') + '\r\n';
        await this.runSubprocess(binStatus.ffmpegPath, [
          '-y',
          '-headers',
          headerLines,
          '-i',
          m3u8Url,
          '-c',
          'copy',
          destPath,
        ]);
        return;
      } catch {
        // Fall through to native segment downloader if ffmpeg fails
      }
    }

    task.statusText = '正在解析 HLS (.m3u8) 分片列表...';
    this.emitProgress(task);
    let playlistText = await this.fetchTextWithRedirects(m3u8Url, headers);
    let basePlaylistUrl = m3u8Url;

    // Handle master playlist (#EXT-X-STREAM-INF) by selecting the last/highest-bitrate variant
    if (playlistText.includes('#EXT-X-STREAM-INF')) {
      const lines = playlistText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const variantUrls = lines.filter((l) => !l.startsWith('#'));
      if (variantUrls.length > 0) {
        const chosenVariant = variantUrls[variantUrls.length - 1];
        basePlaylistUrl = new URL(chosenVariant, m3u8Url).toString();
        playlistText = await this.fetchTextWithRedirects(basePlaylistUrl, headers);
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

    const tmpCombined = `${destPath}.part`;
    if (fs.existsSync(tmpCombined)) {
      try { fs.unlinkSync(tmpCombined); } catch {}
    }

    for (let i = 0; i < segmentUrls.length; i++) {
      const segTmp = `${destPath}.seg-${i}.tmp`;
      try {
        await this.downloadFileWithRedirects(segmentUrls[i], segTmp, headers);
        const buf = fs.readFileSync(segTmp);
        fs.appendFileSync(tmpCombined, buf);
        task.percent = Math.min(99, Math.round(((i + 1) / segmentUrls.length) * 100));
        task.statusText = `正在下载并合并 HLS 视频分片 (${i + 1}/${segmentUrls.length})...`;
        this.emitProgress(task);
      } finally {
        if (fs.existsSync(segTmp)) {
          try { fs.unlinkSync(segTmp); } catch {}
        }
      }
    }

    if (fs.existsSync(destPath)) {
      fs.unlinkSync(destPath);
    }
    fs.renameSync(tmpCombined, destPath);
  }

  private fetchTextWithRedirects(
    url: string,
    headers: Record<string, string>,
    redirectDepth: number = 0
  ): Promise<string> {
    if (redirectDepth > 6) {
      return Promise.reject(new Error('重定向次数过多'));
    }
    return new Promise((resolve, reject) => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch {
        reject(new Error(`无效的媒体地址: ${url}`));
        return;
      }
      const client = parsedUrl.protocol === 'https:' ? https : http;
      const req = client.get(parsedUrl, { headers, timeout: 15000 }, (res) => {
        const statusCode = res.statusCode || 0;
        if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
          res.resume();
          const nextUrl = new URL(res.headers.location, parsedUrl).toString();
          this.fetchTextWithRedirects(nextUrl, headers, redirectDepth + 1).then(resolve).catch(reject);
          return;
        }
        if (statusCode < 200 || statusCode >= 300) {
          res.resume();
          reject(new Error(`HTTP 响应状态异常 (${statusCode})`));
          return;
        }
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
        res.on('error', reject);
      });
      req.on('timeout', () => req.destroy(new Error('连接超时')));
      req.on('error', reject);
    });
  }

  private async tryFetchBilibiliProgressiveMp4(platform: PlatformId): Promise<string | null> {
    const view = this.platformManager.getPlatformView(platform);
    if (!view || view.webContents.isDestroyed()) return null;
    try {
      const mp4Url = await view.webContents.executeJavaScript(`
        (async () => {
          try {
            const state = window.__INITIAL_STATE__;
            const bvid = state?.bvid || state?.videoData?.bvid;
            const cid = state?.cid || state?.videoData?.cid || state?.videoData?.pages?.[0]?.cid;
            if (!bvid || !cid) return null;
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
    retriedWithoutFfmpeg: boolean = false
  ): Promise<MediaDownloadTask> {
    if (!binStatus.ytdlpPath) {
      throw new Error('未检测到本地 yt-dlp 可执行文件');
    }

    task.engine = 'engine-b';
    task.statusText = '正在导出当前会话 Cookie 并启动引擎 B (yt-dlp)...';
    this.emitProgress(task);

    const cookieFilePath = await this.exportTempCookieFile(task.platform);
    const ext = mode === 'audio' ? (binStatus.ffmpegAvailable ? 'mp3' : 'm4a') : 'mp4';
    const outputTemplate = path.join(this.downloadDir, `${safeTitle}.%(ext)s`);
    const expectedOutputPath = path.join(this.downloadDir, `${safeTitle}.${ext}`);

    const args: string[] = [
      '--no-playlist',
      '--no-warnings',
      '--newline',
      '--user-agent',
      DEFAULT_USER_AGENT,
      '--referer',
      PLATFORM_REFERERS[task.platform] || sniffed.pageUrl,
      '-o',
      outputTemplate,
    ];

    if (cookieFilePath) {
      args.push('--cookies', cookieFilePath);
    }

    if (binStatus.ffmpegAvailable && binStatus.ffmpegPath) {
      args.push('--ffmpeg-location', path.dirname(binStatus.ffmpegPath));
    }

    if (mode === 'audio') {
      if (binStatus.ffmpegAvailable) {
        args.push('-x', '--audio-format', 'mp3', '--audio-quality', '0');
      } else {
        args.push('-f', 'bestaudio[ext=m4a]/bestaudio');
      }
    } else {
      if (binStatus.ffmpegAvailable) {
        args.push(
          '-f',
          'bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best',
          '--merge-output-format',
          'mp4'
        );
      } else {
        args.push('-f', 'best[ext=mp4]/best');
      }
    }

    args.push(sniffed.pageUrl);

    try {
      await new Promise<void>((resolve, reject) => {
        const proc = spawn(binStatus.ytdlpPath!, args, {
          windowsHide: true,
        });

        let stderrBuf = '';

        proc.stdout.on('data', (chunk: Buffer) => {
          const line = chunk.toString('utf-8');
          const match = line.match(/\[download\]\s+(\d+(?:\.\d+)?)%/);
          if (match) {
            const pct = Math.min(99, Math.round(parseFloat(match[1])));
            task.percent = pct;
            task.statusText = `引擎 B (yt-dlp) 正在下载 (${pct}%)...`;
            this.emitProgress(task);
          } else if (line.includes('[Merger]') || line.includes('[ExtractAudio]')) {
            task.status = 'merging';
            task.percent = 95;
            task.statusText = '正在调用 FFmpeg 静默合并处理...';
            this.emitProgress(task);
          }
        });

        proc.stderr.on('data', (chunk: Buffer) => {
          stderrBuf += chunk.toString('utf-8');
        });

        proc.on('error', (err) => {
          reject(err);
        });

        proc.on('close', (code) => {
          if (code === 0) {
            resolve();
          } else {
            reject(new Error(stderrBuf.trim().slice(-200) || `yt-dlp 退出码 ${code}`));
          }
        });
      });

      let resolvedOutput = expectedOutputPath;
      if (!fs.existsSync(resolvedOutput)) {
        try {
          const matchFile = fs
            .readdirSync(this.downloadDir)
            .find((f) => f.startsWith(`${safeTitle}.`) && !f.endsWith('.part') && !f.endsWith('.ytdl'));
          if (matchFile) {
            resolvedOutput = path.join(this.downloadDir, matchFile);
          } else {
            resolvedOutput = this.downloadDir;
          }
        } catch {
          resolvedOutput = this.downloadDir;
        }
      }

      task.status = 'completed';
      task.percent = 100;
      task.outputPath = resolvedOutput;
      task.statusText = mode === 'audio' ? '音频提取完成 (引擎 B)' : '高清无水印视频下载完成 (引擎 B)';
      this.emitProgress(task);
      return task;
    } catch (err) {
      // If yt-dlp failed while trying to invoke a corrupted ffmpeg binary, retry once without ffmpeg
      if (binStatus.ffmpegAvailable && !retriedWithoutFfmpeg) {
        return await this.executeYtdlpDownload(
          task,
          sniffed,
          safeTitle,
          mode,
          { ...binStatus, ffmpegAvailable: false, ffmpegPath: null },
          true
        );
      }
      throw err;
    } finally {
      if (cookieFilePath && fs.existsSync(cookieFilePath)) {
        try {
          fs.unlinkSync(cookieFilePath);
        } catch {}
      }
    }
  }

  private async getCookieHeaderForPlatform(platform: PlatformId): Promise<string> {
    try {
      const ses = this.sessionManager.getSession(platform);
      if (!ses || !ses.cookies || typeof ses.cookies.get !== 'function') return '';
      const cookies = await ses.cookies.get({});
      return cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    } catch {
      return '';
    }
  }

  private async exportTempCookieFile(platform: PlatformId): Promise<string | null> {
    try {
      const ses = this.sessionManager.getSession(platform);
      if (!ses || !ses.cookies || typeof ses.cookies.get !== 'function') return null;
      const cookies = await ses.cookies.get({});
      if (!cookies || cookies.length === 0) return null;
      const content = formatNetscapeCookieFile(cookies);
      const tmpPath = path.join(os.tmpdir(), `trivideo-cookies-${platform}-${Date.now()}.txt`);
      fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode: 0o600 });
      return tmpPath;
    } catch {
      return null;
    }
  }

  private guessImageExtension(url: string): string {
    const lower = url.toLowerCase();
    if (lower.includes('.png') || lower.includes('format/png')) return '.png';
    if (lower.includes('.webp') && !lower.includes('format/png')) return '.webp';
    return '.jpg';
  }

  private runSubprocess(exePath: string, args: string[]): Promise<void> {
    return new Promise((resolve, reject) => {
      const proc = spawn(exePath, args, { windowsHide: true });
      let stderr = '';
      proc.stderr.on('data', (d: Buffer) => {
        stderr += d.toString('utf-8');
      });
      proc.on('error', (err) => reject(err));
      proc.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error(stderr.trim().slice(-200) || `Subprocess exited with code ${code}`));
      });
    });
  }

  private downloadFileWithRedirects(
    url: string,
    destPath: string,
    headers: Record<string, string>,
    onProgress?: (transferred: number, total: number) => void,
    redirectDepth: number = 0
  ): Promise<void> {
    if (redirectDepth > 6) {
      return Promise.reject(new Error('重定向次数过多'));
    }

    return new Promise((resolve, reject) => {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(url);
      } catch (e) {
        reject(new Error(`无效的媒体地址: ${url}`));
        return;
      }

      const client = parsedUrl.protocol === 'https:' ? https : http;
      const req = client.get(
        parsedUrl,
        {
          headers,
          timeout: 30000,
        },
        (res) => {
          const statusCode = res.statusCode || 0;
          if ([301, 302, 303, 307, 308].includes(statusCode) && res.headers.location) {
            res.resume();
            const nextUrl = new URL(res.headers.location, parsedUrl).toString();
            this.downloadFileWithRedirects(nextUrl, destPath, headers, onProgress, redirectDepth + 1)
              .then(resolve)
              .catch(reject);
            return;
          }

          if (statusCode < 200 || statusCode >= 300) {
            res.resume();
            reject(new Error(`HTTP 响应状态异常 (${statusCode})`));
            return;
          }

          const totalBytes = parseInt(String(res.headers['content-length'] || '0'), 10) || 0;
          let transferredBytes = 0;

          const dir = path.dirname(destPath);
          if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
          }

          const tmpPath = `${destPath}.part`;
          const fileStream = fs.createWriteStream(tmpPath);

          res.on('data', (chunk: Buffer) => {
            transferredBytes += chunk.length;
            if (onProgress) {
              onProgress(transferredBytes, totalBytes);
            }
          });

          res.pipe(fileStream);

          fileStream.on('finish', () => {
            fileStream.close(() => {
              try {
                if (fs.existsSync(destPath)) {
                  fs.unlinkSync(destPath);
                }
                fs.renameSync(tmpPath, destPath);
                resolve();
              } catch (err) {
                reject(err);
              }
            });
          });

          fileStream.on('error', (err) => {
            try {
              if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
            } catch {}
            reject(err);
          });
        }
      );

      req.on('timeout', () => {
        req.destroy(new Error('媒体流连接超时'));
      });

      req.on('error', (err) => {
        reject(err);
      });
    });
  }

  public async openDownloadFolder(targetPath?: string): Promise<void> {
    try {
      if (!fs.existsSync(this.downloadDir)) {
        fs.mkdirSync(this.downloadDir, { recursive: true });
      }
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

function requestEngineAllowsA(engine: MediaEngineType): boolean {
  return engine !== 'engine-b';
}
