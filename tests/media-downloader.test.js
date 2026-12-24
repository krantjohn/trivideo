const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const EventEmitter = require('node:events');

function getTempDir(prefix = 'trivideo-dl-test') {
  const dir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// Setup Mock Electron in require.cache before requiring main modules
class MockWebContents extends EventEmitter {
  constructor() {
    super();
    this.audioMuted = false;
    this.loadedUrls = [];
    this.destroyed = false;
    this.mockDomResult = null;
    this.currentTitle = '测试作品标题';
  }
  setAudioMuted(val) { this.audioMuted = val; }
  isAudioMuted() { return this.audioMuted; }
  send(channel, ...args) { this.emit(channel, ...args); }
  executeJavaScript() {
    return Promise.resolve(this.mockDomResult);
  }
  loadURL(url) {
    if (this.destroyed) return Promise.reject(new Error('destroyed'));
    this.loadedUrls.push(url);
    return Promise.resolve();
  }
  setWindowOpenHandler() {}
  canGoBack() { return true; }
  canGoForward() { return false; }
  isLoading() { return false; }
  getURL() { return this.loadedUrls[this.loadedUrls.length - 1] || 'https://www.xiaohongshu.com/explore/66aabbcc'; }
  getTitle() { return this.currentTitle; }
  isDestroyed() { return this.destroyed; }
  goBack() {}
  goForward() {}
  reload() {}
  stop() {}
}

class MockWebContentsView {
  constructor() {
    this.webContents = new MockWebContents();
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
    this.visible = true;
  }
  setBounds(b) { this.bounds = b; }
  getBounds() { return this.bounds; }
  setVisible(v) { this.visible = v; }
}

class MockContentView {
  constructor() {
    this.children = [];
  }
  addChildView(v) {
    if (!this.children.includes(v)) this.children.push(v);
  }
  removeChildView(v) {
    const idx = this.children.indexOf(v);
    if (idx !== -1) this.children.splice(idx, 1);
  }
}

class MockBrowserWindow extends EventEmitter {
  constructor() {
    super();
    this.contentView = new MockContentView();
    this._isMaximized = false;
    this._isFullScreen = false;
    this._contentBounds = { x: 0, y: 0, width: 1440, height: 900 };
    this.webContents = new MockWebContents();
  }
  isMaximized() { return this._isMaximized; }
  maximize() { this._isMaximized = true; }
  unmaximize() { this._isMaximized = false; }
  isFullScreen() { return this._isFullScreen; }
  setFullScreen(val) { this._isFullScreen = val; }
  getContentBounds() { return this._contentBounds; }
  isDestroyed() { return false; }
}

const mockElectron = {
  app: {
    getPath: () => os.tmpdir(),
    isPackaged: false,
  },
  BrowserWindow: MockBrowserWindow,
  WebContentsView: MockWebContentsView,
  shell: {
    openExternal() {},
    showItemInFolder() {},
    openPath: async () => '',
  },
  session: {
    fromPartition() {
      return { setPermissionRequestHandler() {} };
    },
  },
};

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: mockElectron,
};

const { StorageManager } = require('../dist/main/storage');
const { PlatformManager } = require('../dist/main/platform-manager');
const {
  MediaDownloader,
  isUiIconOrAvatarUrl,
  isSeparatedDashStream,
  normalizeWatermarkFreeVideoUrl,
  normalizeHighResImageUrl,
  classifyNetworkMediaUrl,
  formatNetscapeCookieFile,
  sanitizeFilename,
  isSamePageContext,
  resolveCanonicalItemUrl,
} = require('../dist/main/media-downloader');

class MockSessionManager {
  constructor() {
    this.listeners = {};
  }
  getSession(platform) {
    const self = this;
    return {
      cookies: {
        get: async () => [
          {
            domain: `.${platform}.com`,
            path: '/',
            secure: true,
            expirationDate: 1893456000,
            name: 'session_token',
            value: `val_${platform}`,
          },
        ],
      },
      webRequest: {
        onResponseStarted(cb) {
          self.listeners[platform] = cb;
        },
      },
      clearStorageData: async () => {},
    };
  }
}

test('Git Isolation & .gitignore: Ignores bin/, downloads/, and *.private.json', () => {
  const gitignore = fs.readFileSync(path.join(__dirname, '../.gitignore'), 'utf-8');
  assert.ok(gitignore.includes('bin/'), '.gitignore must ignore bin/');
  assert.ok(gitignore.includes('downloads/'), '.gitignore must ignore downloads/');
  assert.ok(gitignore.includes('*.private.json'), '.gitignore must ignore *.private.json');
  assert.ok(gitignore.includes('private-dev'), '.gitignore must include private-dev branch isolation warning');
});

test('Engine A Helpers: Watermark-free URL normalization and high-res image extraction', () => {
  // 1. Douyin playwm -> play conversion
  const dyRaw = 'https://aweme.snssdk.com/aweme/v1/playwm/?video_id=v0200fg10000c123&ratio=1080p&watermark=1';
  const dyClean = normalizeWatermarkFreeVideoUrl(dyRaw, 'douyin');
  assert.ok(dyClean.includes('/aweme/v1/play/'), 'Douyin playwm must be converted to play');
  assert.ok(dyClean.includes('watermark=0'), 'Douyin watermark=1 must be converted to watermark=0');

  // 2. Xiaohongshu originVideoKey -> direct CDN stream
  const xhsVideo = normalizeWatermarkFreeVideoUrl('spectrum/1040g0k031abc1234567', 'xiaohongshu');
  assert.equal(xhsVideo, 'https://sns-video-bd.xhscdn.com/spectrum/1040g0k031abc1234567');

  // 3. Xiaohongshu watermark-free high-res image URL conversion
  const xhsImgRaw = 'https://sns-webpic-qc.xhscdn.com/20261027/notes_pre_post/1040g00831abcdef1234567890!nd_dft_wlteh_webp_3';
  const xhsImgClean = normalizeHighResImageUrl(xhsImgRaw, 'xiaohongshu');
  assert.equal(xhsImgClean, 'https://ci.xiaohongshu.com/notes_pre_post/1040g00831abcdef1234567890');

  // 4. Bilibili Dynamic / Opus @... suffix stripping
  const biliImgRaw = 'https://i0.hdslb.com/bfs/new_dyn/987654321abcdef.jpg@518w_518h_1e_1c.webp';
  const biliImgClean = normalizeHighResImageUrl(biliImgRaw, 'bilibili');
  assert.equal(biliImgClean, 'https://i0.hdslb.com/bfs/new_dyn/987654321abcdef.jpg');

  // 5. Kuaishou atlas thumbnail query stripping
  const ksImgRaw = 'https://tx2.a.yximgs.com/ufile/atlas/NTIxMjM0_0.webp?clientCacheKey=3x123_b.jpg';
  const ksImgClean = normalizeHighResImageUrl(ksImgRaw, 'kuaishou');
  assert.equal(ksImgClean, 'https://tx2.a.yximgs.com/ufile/atlas/NTIxMjM0_0.webp');

  // 6. Douyin watermarked image template -> ~tplv-obj.image
  const dyImgRaw = 'https://p3-pc-sign.douyinpic.com/tos-cn-i-0813/abc123~tplv-dy-water-v2:540:960.webp?x-expires=123';
  const dyImgClean = normalizeHighResImageUrl(dyImgRaw, 'douyin');
  assert.ok(dyImgClean.includes('~tplv-obj.image'), 'Douyin watermark template should normalize to ~tplv-obj.image');
});

test('Engine A Helpers: UI Icon & Avatar Filter accurately rejects icons and keeps real post images', () => {
  assert.equal(isUiIconOrAvatarUrl('https://i0.hdslb.com/bfs/face/member_avatar.jpg'), true);
  assert.equal(isUiIconOrAvatarUrl('https://p3.douyinpic.com/aweme/100x100/user_avatar.jpeg'), true);
  assert.equal(isUiIconOrAvatarUrl('https://www.xiaohongshu.com/favicon.ico'), true);
  assert.equal(isUiIconOrAvatarUrl('data:image/svg+xml;base64,PHN2Zz4='), true);

  assert.equal(isUiIconOrAvatarUrl('https://i0.hdslb.com/bfs/new_dyn/highres_artwork.png'), false);
  assert.equal(isUiIconOrAvatarUrl('https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831abcdef1234567890'), false);
  assert.equal(isUiIconOrAvatarUrl('https://p3-pc-sign.douyinpic.com/tos-cn-i-0813/aweme-images-hd.webp'), false);
  assert.equal(isUiIconOrAvatarUrl('https://p3-pc-sign.douyinpic.com/tos-cn-i-0813/abc123~tplv-obj.image'), false);
});

test('Engine A Helpers: Passive Network Stream Classifier identifies video, audio, and high-res images', () => {
  // Bilibili DASH video vs audio .m4s
  assert.equal(
    classifyNetworkMediaUrl('https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/12/34/1234-1-30080.m4s', 'video/iso.segment', 5000000, 'bilibili'),
    'video'
  );
  assert.equal(
    classifyNetworkMediaUrl('https://upos-sz-mirrorcos.bilivideo.com/upgcxcode/12/34/1234-1-30280.m4s', 'audio/mp4', 800000, 'bilibili'),
    'audio'
  );

  // YouTube range/ump chunks must be ignored in passive sniffer
  assert.equal(
    classifyNetworkMediaUrl('https://rr1---sn-abc.googlevideo.com/videoplayback?mime=video%2Fmp4&range=0-12345&ump=1', 'video/mp4', 200000, 'youtube'),
    null
  );
  assert.equal(
    isSeparatedDashStream('https://rr1---sn-abc.googlevideo.com/videoplayback?mime=video%2Fmp4&aitags=137', 'youtube'),
    true
  );

  // Douyin video stream
  assert.equal(
    classifyNetworkMediaUrl('https://v26-web.douyinvod.com/abc/video.mp4', 'video/mp4', 2500000, 'douyin'),
    'video'
  );

  // Xiaohongshu high-res note image vs small thumbnail
  assert.equal(
    classifyNetworkMediaUrl('https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831abcdef1234567890', 'image/webp', 120000, 'xiaohongshu'),
    'image'
  );
  assert.equal(
    classifyNetworkMediaUrl('https://sns-webpic-qc.xhscdn.com/2026/avatar/small.jpg', 'image/jpeg', 5000, 'xiaohongshu'),
    null
  );
});

test('Engine B Helpers: Netscape Cookie formatting and filename sanitization', () => {
  const cookieText = formatNetscapeCookieFile([
    {
      domain: '.bilibili.com',
      path: '/',
      secure: true,
      expirationDate: 1800000000,
      name: 'SESSDATA',
      value: 'abc123xyz',
    },
  ]);
  assert.ok(cookieText.startsWith('# Netscape HTTP Cookie File'));
  assert.ok(cookieText.includes('.bilibili.com\tTRUE\t/\tTRUE\t1800000000\tSESSDATA\tabc123xyz'));

  const safe = sanitizeFilename('【4K无水印】测试: 标题/含特殊*字符?|"<>');
  assert.ok(!/[<>:"/\\|?*]/.test(safe));
  assert.ok(safe.includes('4K无水印'));
});

test('Multi-Pane Focus Awareness: Clicking/focusing inside WebContentsView updates target pane for download', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({
    platformSetupCompleted: true,
    enabledPlatformIds: ['bilibili', 'youtube', 'douyin', 'kuaishou', 'xiaohongshu'],
  });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 10,
  });

  // Enter Quad mode (4 screens)
  pm.setLayoutMode('quad');
  pm.setPanePlatform('pane-1', 'bilibili');
  pm.setPanePlatform('pane-2', 'youtube');
  pm.setPanePlatform('pane-3', 'douyin');
  pm.setPanePlatform('pane-4', 'xiaohongshu');

  // Simulate user clicking inside Screen 4 (xiaohongshu WebContentsView)
  const xhsView = pm.getPlatformView('xiaohongshu');
  xhsView.webContents.mockDomResult = {
    title: '小红书穿搭图文笔记',
    author: '时尚博主',
    imageUrls: [
      'https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831abcdef1234567891!nd_dft_wlteh_webp_3',
      'https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831abcdef1234567892!nd_dft_wlteh_webp_3',
    ],
    isImagePost: true,
  };
  xhsView.webContents.emit('focus');

  // Verify focusedPaneId automatically shifted to pane-4
  assert.equal(pm.getSplitConfig().focusedPaneId, 'pane-4');

  // Sniff without passing paneId -> must auto-detect Screen 4 (xiaohongshu)
  const sniffed = await downloader.sniffCurrentMedia();
  assert.equal(sniffed.paneId, 'pane-4');
  assert.equal(sniffed.platform, 'xiaohongshu');
  assert.ok(sniffed.paneLabel.includes('屏幕 4'));
  assert.equal(sniffed.isImagePost, true);
  assert.equal(sniffed.imageUrls.length, 2);
  assert.ok(sniffed.imageUrls[0].startsWith('https://ci.xiaohongshu.com/'));
});

test('Cross-Post Sniffer Isolation: Navigating from Video/Image Post A to Image Post B does not leak stale streams', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  pm.switchPlatform('xiaohongshu');
  const xhsView = pm.getPlatformView('xiaohongshu');

  // 1. User visits Post A (recorded passive video and 2 passive images from Post A)
  await xhsView.webContents.loadURL('https://www.xiaohongshu.com/explore/postA');
  downloader.recordSniffedStream('xiaohongshu', {
    url: 'https://sns-video-bd.xhscdn.com/stale_postA_video.mp4',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 1000000,
    timestamp: Date.now(),
    pageUrl: 'https://www.xiaohongshu.com/explore/postA',
  });
  downloader.recordSniffedStream('xiaohongshu', {
    url: 'https://ci.xiaohongshu.com/notes_pre_post/stale_postA_img1?imageView2/2/w/format/png',
    kind: 'image',
    contentType: 'image/png',
    contentLength: 200000,
    timestamp: Date.now(),
    pageUrl: 'https://www.xiaohongshu.com/explore/postA',
  });

  // 2. User navigates to Image Post B which has 2 images in DOM and no video
  await xhsView.webContents.loadURL('https://www.xiaohongshu.com/explore/postB');
  xhsView.webContents.mockDomResult = {
    title: '笔记B纯图文',
    isImagePost: true,
    videoUrl: '',
    imageUrls: [
      'https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831postb1111111111!nd_dft_wlteh_webp_3',
      'https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831postb2222222222!nd_dft_wlteh_webp_3',
    ],
  };

  const sniffedB = await downloader.sniffCurrentMedia();
  assert.equal(sniffedB.isImagePost, true);
  assert.equal(sniffedB.videoUrl, undefined, 'Stale passive video from Post A must not attach to Image Post B');
  assert.equal(sniffedB.imageUrls.length, 2, 'Passive images from Post A must not pollute Post B DOM gallery');
  assert.ok(sniffedB.imageUrls.every((u) => u.includes('postb')));
});

test('End-to-End Local Download: Engine A Video (.mp4), Audio (.m4a), HLS (.m3u8), and High-Res Images (.png) + Anti-Scraping Guard', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);

  const downloadDir = path.join(tmpDir, 'downloads');
  const binDir = path.join(tmpDir, 'bin');
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir,
    downloadDir,
    minManualIntervalMs: 5,
  });

  // Start a local HTTP test media server
  const fakeVideoPayload = Buffer.alloc(64 * 1024, 0x42);
  const fakeImagePayload = Buffer.alloc(32 * 1024, 0x89);
  const fakeSeg1 = Buffer.alloc(16 * 1024, 0x11);
  const fakeSeg2 = Buffer.alloc(16 * 1024, 0x22);

  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/video.mp4')) {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(fakeVideoPayload.length),
      });
      res.end(fakeVideoPayload);
    } else if (req.url.startsWith('/playlist.m3u8')) {
      const m3u8Content = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '#EXTINF:4.0,',
        '/seg1.ts',
        '#EXTINF:4.0,',
        '/seg2.ts',
        '#EXT-X-ENDLIST',
      ].join('\n');
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(m3u8Content);
    } else if (req.url.startsWith('/seg1.ts')) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(fakeSeg1.length) });
      res.end(fakeSeg1);
    } else if (req.url.startsWith('/seg2.ts')) {
      res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': String(fakeSeg2.length) });
      res.end(fakeSeg2);
    } else if (req.url.startsWith('/img1.png') || req.url.startsWith('/img2.png')) {
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': String(fakeImagePayload.length),
      });
      res.end(fakeImagePayload);
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Test Watermark-free Video Download (.mp4)
    pm.switchPlatform('douyin');
    const dyView = pm.getPlatformView('douyin');
    dyView.webContents.mockDomResult = {
      title: '抖音测试无水印短视频',
      videoUrl: `${baseUrl}/video.mp4`,
      qualityLabel: '抖音高清无水印原片流',
    };

    const sniffedVideo = await downloader.sniffCurrentMedia();
    assert.equal(sniffedVideo.platform, 'douyin');
    assert.equal(sniffedVideo.videoUrl, `${baseUrl}/video.mp4`);

    await new Promise((r) => setTimeout(r, 15));
    const videoTask = await downloader.startMediaDownload({
      type: 'video',
      sniffedInfo: sniffedVideo,
    });
    assert.equal(videoTask.status, 'completed');
    assert.equal(videoTask.percent, 100);
    assert.ok(videoTask.outputPath.endsWith('.mp4'));
    assert.equal(fs.statSync(videoTask.outputPath).size, fakeVideoPayload.length);

    // 2. Test Audio Extraction (.m4a direct stream save when ffmpeg is absent)
    await new Promise((r) => setTimeout(r, 15));
    const audioTask = await downloader.startMediaDownload({
      type: 'audio',
      sniffedInfo: sniffedVideo,
    });
    assert.equal(audioTask.status, 'completed');
    assert.ok(audioTask.outputPath.endsWith('.m4a'));
    assert.equal(fs.statSync(audioTask.outputPath).size, fakeVideoPayload.length);

    // 3. Test HLS (.m3u8) Segment Download & Assembly (ensures .m3u8 is not saved as raw text)
    await new Promise((r) => setTimeout(r, 15));
    const m3u8Task = await downloader.startMediaDownload({
      type: 'video',
      sniffedInfo: {
        ...sniffedVideo,
        title: 'HLS流媒体测试',
        videoUrl: `${baseUrl}/playlist.m3u8`,
      },
    });
    assert.equal(m3u8Task.status, 'completed');
    assert.equal(fs.statSync(m3u8Task.outputPath).size, fakeSeg1.length + fakeSeg2.length);

    // 4. Test High-Res Image Album Save (.png)
    await new Promise((r) => setTimeout(r, 15));
    const imageSniffed = {
      ...sniffedVideo,
      platform: 'xiaohongshu',
      title: '小红书高清画册测试',
      isImagePost: true,
      hasImages: true,
      imageUrls: [`${baseUrl}/img1.png`, `${baseUrl}/img2.png`],
    };
    const imgTask = await downloader.startMediaDownload({
      type: 'images',
      sniffedInfo: imageSniffed,
    });
    assert.equal(imgTask.status, 'completed');
    assert.equal(imgTask.savedFiles.length, 2);
    assert.ok(fs.existsSync(imgTask.savedFiles[0]));
    assert.ok(fs.existsSync(imgTask.savedFiles[1]));

    // 5. Test Anti-Scraping Guard: Reject batch array input
    await assert.rejects(
      async () => {
        await downloader.startMediaDownload([{ type: 'video' }]);
      },
      /严禁批量请求/
    );
  } finally {
    server.close();
  }
});

test('Corrupted or Missing bin/ffmpeg.exe Resilience: Bilibili DASH fallback & Audio fallback', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);

  const downloadDir = path.join(tmpDir, 'downloads');
  const binDir = path.join(tmpDir, 'bin');
  fs.mkdirSync(binDir, { recursive: true });

  // 1. 0-byte ffmpeg.exe must be rejected by getBinaryStatus()
  const isWin = process.platform === 'win32';
  const ffmpegFile = path.join(binDir, isWin ? 'ffmpeg.exe' : 'ffmpeg');
  fs.writeFileSync(ffmpegFile, '');

  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir,
    downloadDir,
    minManualIntervalMs: 5,
  });
  assert.equal(downloader.getBinaryStatus().ffmpegAvailable, false, '0-byte ffmpeg binary must be treated as unavailable');

  // 2. Non-empty corrupted ffmpeg.exe must gracefully fall back during Audio & Bilibili DASH downloads
  fs.writeFileSync(ffmpegFile, 'CORRUPTED_NOT_A_VALID_PE_BINARY');
  if (!isWin) fs.chmodSync(ffmpegFile, 0o755);

  const fakeProgMp4 = Buffer.alloc(48 * 1024, 0x55);
  const fakeAudioPayload = Buffer.alloc(24 * 1024, 0x33);
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/dash-v.m4s')) {
      res.writeHead(200, { 'Content-Type': 'video/iso.segment', 'Content-Length': '1024' });
      res.end(Buffer.alloc(1024, 0x11));
    } else if (req.url.startsWith('/dash-a.m4s')) {
      res.writeHead(200, { 'Content-Type': 'audio/mp4', 'Content-Length': String(fakeAudioPayload.length) });
      res.end(fakeAudioPayload);
    } else if (req.url.startsWith('/fallback-progressive.mp4')) {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(fakeProgMp4.length) });
      res.end(fakeProgMp4);
    } else {
      res.writeHead(404);
      res.end();
    }
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    pm.switchPlatform('bilibili');
    const biliView = pm.getPlatformView('bilibili');
    // Mock tryFetchBilibiliProgressiveMp4 response on executeJavaScript
    biliView.webContents.mockDomResult = `${baseUrl}/fallback-progressive.mp4`;

    // Audio download with corrupted ffmpeg.exe must preserve the downloaded audio stream as .m4a
    await new Promise((r) => setTimeout(r, 15));
    const audioTask = await downloader.startMediaDownload({
      type: 'audio',
      sniffedInfo: {
        platform: 'bilibili',
        paneId: 'pane-1',
        paneLabel: '单屏 · 哔哩哔哩',
        pageUrl: 'https://www.bilibili.com/video/BV1test',
        title: 'B站音频损坏FFmpeg兜底测试',
        hasVideo: true,
        hasAudio: true,
        hasImages: false,
        isImagePost: false,
        videoUrl: `${baseUrl}/dash-v.m4s`,
        audioUrl: `${baseUrl}/dash-a.m4s`,
        imageUrls: [],
        qualityLabel: 'B站 DASH',
        engineRecommended: 'engine-a',
        sniffTimestamp: Date.now(),
      },
    });
    assert.equal(audioTask.status, 'completed');
    assert.ok(audioTask.outputPath.endsWith('.m4a'), 'Should fallback to .m4a when ffmpeg is corrupted');
    assert.equal(fs.statSync(audioTask.outputPath).size, fakeAudioPayload.length);

    // Bilibili DASH video download with corrupted ffmpeg.exe must fallback to progressive MP4 instead of saving mute .m4s
    await new Promise((r) => setTimeout(r, 15));
    const videoTask = await downloader.startMediaDownload({
      type: 'video',
      sniffedInfo: {
        platform: 'bilibili',
        paneId: 'pane-1',
        paneLabel: '单屏 · 哔哩哔哩',
        pageUrl: 'https://www.bilibili.com/video/BV1test',
        title: 'B站视频损坏FFmpeg兜底测试',
        hasVideo: true,
        hasAudio: true,
        hasImages: false,
        isImagePost: false,
        videoUrl: `${baseUrl}/dash-v.m4s`,
        audioUrl: `${baseUrl}/dash-a.m4s`,
        imageUrls: [],
        qualityLabel: 'B站 DASH',
        engineRecommended: 'engine-a',
        sniffTimestamp: Date.now(),
      },
    });
    assert.equal(videoTask.status, 'completed');
    assert.ok(videoTask.outputPath.endsWith('.mp4'));
    assert.equal(fs.statSync(videoTask.outputPath).size, fakeProgMp4.length);
  } finally {
    server.close();
  }
});

test('Anti-Scraping Cooldown Guard: Rejects rapid automated calls within minManualIntervalMs', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5000,
  });

  // First call sets lastManualTriggerAt (fails gracefully since no URL, returning error task)
  await downloader.startMediaDownload({ type: 'images', sniffedInfo: { platform: 'douyin', title: 't', imageUrls: [] } });

  // Immediate second call within 5000ms must be rejected by anti-scraping cooldown guard
  await assert.rejects(
    async () => {
      await downloader.startMediaDownload({ type: 'video' });
    },
    /防风控单次触发保护/
  );
});

test('UI Components Verification: TopNav trigger, DownloadModal 3 buttons, image highlight, and folder open', () => {
  const topNavCode = fs.readFileSync(path.join(__dirname, '../src/renderer/components/TopNav.tsx'), 'utf-8');
  const modalCode = fs.readFileSync(path.join(__dirname, '../src/renderer/components/DownloadModal.tsx'), 'utf-8');
  const appCode = fs.readFileSync(path.join(__dirname, '../src/renderer/App.tsx'), 'utf-8');

  assert.ok(topNavCode.includes('data-id="btn-media-download"'), 'TopNav must include media download trigger button');
  assert.ok(modalCode.includes('下载视频'), 'DownloadModal must include video download button');
  assert.ok(modalCode.includes('提取音频'), 'DownloadModal must include audio extraction button');
  assert.ok(modalCode.includes('保存图片'), 'DownloadModal must include image save button');
  assert.ok(modalCode.includes('isImagePost && realImageCount > 0'), 'DownloadModal must highlight image button ONLY for genuine image posts, not normal video covers');
  assert.ok(modalCode.includes('一键打开所在文件夹'), 'DownloadProgressBar must support "一键打开所在文件夹"');
  assert.ok(appCode.includes('<DownloadModal'), 'App.tsx must mount DownloadModal');
  assert.ok(appCode.includes('<DownloadProgressBar'), 'App.tsx must mount non-blocking DownloadProgressBar');
  assert.ok(appCode.includes('sniffRequestIdRef'), 'App.tsx must guard against mid-sniff pane switch race conditions');
});

test('Page Context & Canonical URL Resolution: Isolates search/profile/modal contexts and resolves single-video URLs', () => {
  // 1. Strict context isolation between Douyin recommendation feed (/), search (/search/...), and profile (/user/self)
  assert.equal(
    isSamePageContext('https://www.douyin.com/', 'https://www.douyin.com/search/%E7%8C%AB%E5%92%AA'),
    false,
    'Douyin recommendation feed (/) must NOT match search results page'
  );
  assert.equal(
    isSamePageContext('https://www.douyin.com/?recommend=1', 'https://www.douyin.com/user/self?showTab=like'),
    false,
    'Douyin recommendation feed must NOT match user profile liked videos page'
  );
  assert.equal(
    isSamePageContext(
      'https://www.douyin.com/user/self?modal_id=7411111111111111111&showTab=like',
      'https://www.douyin.com/user/self?modal_id=7422222222222222222&showTab=like'
    ),
    false,
    'Different modal_id values on user profile must NOT be treated as the same page context'
  );
  assert.equal(
    isSamePageContext(
      'https://www.douyin.com/search/cat?modal_id=7411111111111111111',
      'https://www.douyin.com/search/cat?modal_id=7411111111111111111'
    ),
    true
  );

  // 2. Canonical single-item URL resolution for Engine B (yt-dlp) and metadata
  assert.equal(
    resolveCanonicalItemUrl('https://www.douyin.com/search/%E6%B5%8B%E8%AF%95?modal_id=7433333333333333333', 'douyin'),
    'https://www.douyin.com/video/7433333333333333333'
  );
  assert.equal(
    resolveCanonicalItemUrl('https://www.douyin.com/user/self?showTab=like', 'douyin', '7444444444444444444', true),
    'https://www.douyin.com/note/7444444444444444444'
  );
  assert.equal(
    resolveCanonicalItemUrl('https://www.kuaishou.com/brilliant', 'kuaishou', '3xabcdef123456'),
    'https://www.kuaishou.com/short-video/3xabcdef123456'
  );
  assert.equal(
    resolveCanonicalItemUrl('https://www.bilibili.com/list/ml123456?bvid=BV1xx411c7mD&p=2', 'bilibili'),
    'https://www.bilibili.com/video/BV1xx411c7mD?p=2'
  );
});

test('Douyin Search & Liked Videos: Ignores stale recommendation feed streams and extracts active search/liked video', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  pm.switchPlatform('douyin');
  const dyView = pm.getPlatformView('douyin');

  // 1. User watches a recommendation video on https://www.douyin.com/
  await dyView.webContents.loadURL('https://www.douyin.com/');
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/rec_old_video_stream.mp4?bytestart=0&byteend=512000',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 4500000,
    timestamp: Date.now(),
    pageUrl: 'https://www.douyin.com/',
    isActivelyStreaming: true,
    hitCount: 4,
  });

  // 2. User searches in Douyin search box -> navigates to /search/猫咪?modal_id=7488888888888888888
  // Even if no new passive stream has been recorded for the search page yet, old recommendation stream MUST NOT leak!
  await dyView.webContents.loadURL('https://www.douyin.com/search/%E7%8C%AB%E5%92%AA?modal_id=7488888888888888888');
  dyView.webContents.mockDomResult = {
    title: '搜索出来的小猫咪合集',
    author: '萌宠博主',
    videoUrl: 'https://aweme.snssdk.com/aweme/v1/play/?video_id=v0200fg10000searchcat&ratio=1080p&line=0',
    activeMediaId: '7488888888888888888',
    inactiveVideoUrls: ['https://v26-web.douyinvod.com/rec_old_video_stream.mp4'],
    qualityLabel: '抖音高清无水印原片流',
  };

  const sniffedSearch = await downloader.sniffCurrentMedia();
  assert.equal(sniffedSearch.title, '搜索出来的小猫咪合集');
  assert.equal(sniffedSearch.pageUrl, 'https://www.douyin.com/video/7488888888888888888');
  assert.ok(
    sniffedSearch.videoUrl.includes('v0200fg10000searchcat'),
    'Must lock onto the active search result video, never the old recommendation video'
  );

  // 3. Even if DOM extraction returns empty videoUrl (MSE blob) on /user/self?showTab=like,
  // stale recommendation feed passive stream from '/' must NOT be used as fallback!
  await dyView.webContents.loadURL('https://www.douyin.com/user/self?showTab=like');
  dyView.webContents.mockDomResult = {
    title: '我喜欢的作品_野生动物纪录片',
    videoUrl: '',
    activeMediaId: '7499999999999999999',
    inactiveVideoUrls: ['https://v26-web.douyinvod.com/rec_old_video_stream.mp4'],
  };

  const sniffedLikedWithoutPassive = await downloader.sniffCurrentMedia();
  assert.equal(
    sniffedLikedWithoutPassive.videoUrl,
    undefined,
    'Must NOT leak recommendation feed stream into /user/self liked videos when MSE blob has no matching passive stream yet'
  );
  assert.equal(sniffedLikedWithoutPassive.pageUrl, 'https://www.douyin.com/video/7499999999999999999');
});

test('Kuaishou Unlogged-in (/brilliant) & CDN Recognition: Filters "精彩推荐" placeholder title and sniffs kwimgs/kwaicdn streams', async () => {
  // 1. Verify kwimgs.com and kwaicdn.com CDN classification
  assert.equal(
    classifyNetworkMediaUrl(
      'https://v2.kwaicdn.com/ksc2/abcd1234_hd.mp4?pkey=123',
      'application/octet-stream',
      3200000,
      'kuaishou'
    ),
    'video',
    'Kuaishou kwaicdn.com stream must be classified as video even with application/octet-stream'
  );
  assert.equal(
    classifyNetworkMediaUrl(
      'https://txmov2.a.kwimgs.com/upic/2026/10/28/19/BMjAyNjEwMjg.mp4',
      'video/mp4',
      2800000,
      'kuaishou'
    ),
    'video',
    'Kuaishou kwimgs.com stream must be classified as video'
  );

  // 2. Verify Kuaishou /brilliant unlogged-in sniffing with Apollo state / passive stream
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  pm.switchPlatform('kuaishou');
  const ksView = pm.getPlatformView('kuaishou');
  await ksView.webContents.loadURL('https://www.kuaishou.com/brilliant');
  ksView.webContents.currentTitle = '快手 - 精彩推荐';

  // Simulate DOM script extracting real caption & photoId from __APOLLO_STATE__ on /brilliant
  ksView.webContents.mockDomResult = {
    title: '街头手艺人制作糖画全过程',
    author: '非遗传承人',
    videoUrl: 'https://txmov2.a.kwimgs.com/upic/2026/10/28/sugar_art_hd.mp4',
    activeMediaId: '3xSugarArt998877',
    qualityLabel: '快手高清无水印原片流',
  };

  const sniffedKs = await downloader.sniffCurrentMedia();
  assert.equal(sniffedKs.platform, 'kuaishou');
  assert.equal(sniffedKs.title, '街头手艺人制作糖画全过程', 'Must use real video caption instead of "精彩推荐"');
  assert.equal(sniffedKs.pageUrl, 'https://www.kuaishou.com/short-video/3xSugarArt998877');
  assert.equal(sniffedKs.videoUrl, 'https://txmov2.a.kwimgs.com/upic/2026/10/28/sugar_art_hd.mp4');
  assert.equal(sniffedKs.hasVideo, true);
});

test('Preloaded Next / Next-Next Video Exclusion: Active playing video beats single-chunk preloads and offscreen videos', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  pm.switchPlatform('douyin');
  const dyView = pm.getPlatformView('douyin');
  await dyView.webContents.loadURL('https://www.douyin.com/');

  const now = Date.now();
  // Currently playing video (Video N) started 3 seconds ago and has streamed multiple chunks
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/current_playing_video_N.mp4',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 8500000,
    timestamp: now - 3000,
    pageUrl: 'https://www.douyin.com/',
    isInitialPreloadSegment: false,
    isActivelyStreaming: true,
    hitCount: 5,
  });

  // Next video (Video N+1) preloaded 500ms ago (initial byte-range 0-512000 chunk, hitCount=1)
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/preloaded_next_video_N_plus_1.mp4',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 512000,
    timestamp: now - 500,
    pageUrl: 'https://www.douyin.com/',
    isInitialPreloadSegment: true,
    isActivelyStreaming: false,
    hitCount: 1,
  });

  // Next-next video (Video N+2) preloaded 100ms ago (also in DOM offscreen inactiveVideoUrls)
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/preloaded_next_next_video_N_plus_2.mp4',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 512000,
    timestamp: now - 100,
    pageUrl: 'https://www.douyin.com/',
    isInitialPreloadSegment: true,
    isActivelyStreaming: false,
    hitCount: 1,
  });

  // Suppose active video uses MSE blob: so domInfo.videoUrl is empty, and offscreen <video> holds N+2 URL
  dyView.webContents.mockDomResult = {
    title: '当前正在播放的视频N',
    videoUrl: '',
    inactiveVideoUrls: ['https://v26-web.douyinvod.com/preloaded_next_next_video_N_plus_2.mp4'],
  };

  const sniffed = await downloader.sniffCurrentMedia();
  assert.equal(
    sniffed.videoUrl,
    'https://v26-web.douyinvod.com/current_playing_video_N.mp4',
    'Must select the actively streaming current video N instead of newer preloaded N+1 or offscreen N+2'
  );
});

test('Offscreen WebContentsView Bounds Preservation: Opening modal keeps viewport width/height intact for DOM sniffing', () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);

  pm.switchPlatform('douyin');
  const dyView = pm.getPlatformView('douyin');
  const visibleBounds = dyView.getBounds();
  assert.ok(visibleBounds.width > 800 && visibleBounds.height > 500);

  // When DownloadModal opens, setPlatformViewVisible(false) is called
  pm.setPlatformViewVisible(false);
  const hiddenBounds = dyView.getBounds();
  assert.equal(
    hiddenBounds.width,
    visibleBounds.width,
    'Hidden WebContentsView must preserve width so virtualized video swipers and getBoundingClientRect do not collapse to 0x0'
  );
  assert.equal(
    hiddenBounds.height,
    visibleBounds.height,
    'Hidden WebContentsView must preserve height so virtualized video swipers and getBoundingClientRect do not collapse to 0x0'
  );
  assert.ok(hiddenBounds.x <= -5000 && hiddenBounds.y <= -5000, 'Hidden view must be positioned offscreen');

  // Verify DOM extraction script contains React Fiber, Apollo State, and visRatio checks
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });
  const dyScript = downloader.buildDomExtractionScript('douyin');
  assert.ok(dyScript.includes('__reactFiber$'), 'Douyin DOM extraction script must inspect React Fiber for active aweme');
  assert.ok(dyScript.includes('__APOLLO_STATE__'), 'Kuaishou DOM extraction script must inspect __APOLLO_STATE__');
  assert.ok(dyScript.includes('inactiveVideoUrls'), 'DOM extraction script must collect inactive offscreen video URLs');
});

test('DOM Extraction Script Execution (VM Sandbox): Douyin React Fiber vs background feed & Kuaishou __APOLLO_STATE__ on /brilliant', async () => {
  const vm = require('node:vm');
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  // 1. Douyin Search Result Video with React Fiber while a paused background recommendation video exists in DOM
  const bgRecVideo = {
    paused: true,
    ended: false,
    readyState: 4,
    currentTime: 12,
    currentSrc: 'https://v26-web.douyinvod.com/bg_recommend_stale.mp4',
    src: 'https://v26-web.douyinvod.com/bg_recommend_stale.mp4',
    poster: '',
    getBoundingClientRect: () => ({ left: 0, top: 0, right: 1200, bottom: 800, width: 1200, height: 800 }),
    querySelectorAll: () => [],
    closest: (sel) => (sel.includes('feed-active-video') ? { querySelector: () => null } : null),
    contains: () => false,
    parentElement: null,
  };

  const activeSearchContainer = {
    __reactFiber$xyz: {
      memoizedProps: {
        awemeInfo: {
          awemeId: '7455555555555555555',
          desc: '搜索页正在播放的Python教程 #编程',
          author: { nickname: '代码导师' },
          video: {
            playAddr: [{ src: 'https://v26-web.douyinvod.com/active_search_fiber_1080p.mp4' }],
          },
        },
      },
      return: null,
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    contains: (el) => el === activeSearchVideo,
    parentElement: null,
  };

  const activeSearchVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    currentTime: 3.5,
    currentSrc: 'blob:https://www.douyin.com/mse-active-blob',
    src: 'blob:https://www.douyin.com/mse-active-blob',
    poster: 'https://p3-pc-sign.douyinpic.com/cover_search.jpeg',
    getBoundingClientRect: () => ({ left: 100, top: 80, right: 1100, bottom: 750, width: 1000, height: 670 }),
    querySelectorAll: () => [],
    closest: (sel) => (sel.includes('search-card-video') || sel.includes('detail-video') ? activeSearchContainer : null),
    contains: (el) => el === activeSearchVideo,
    parentElement: activeSearchContainer,
  };

  const offscreenPreloadVideo = {
    paused: true,
    ended: false,
    readyState: 2,
    currentTime: 0,
    currentSrc: 'https://v26-web.douyinvod.com/offscreen_next_preload.mp4',
    src: 'https://v26-web.douyinvod.com/offscreen_next_preload.mp4',
    getBoundingClientRect: () => ({ left: 100, top: 850, right: 1100, bottom: 1520, width: 1000, height: 670 }),
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => false,
    parentElement: null,
  };

  const dySandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    },
    location: {
      href: 'https://www.douyin.com/search/python?modal_id=7455555555555555555',
      pathname: '/search/python',
      search: '?modal_id=7455555555555555555',
      hostname: 'www.douyin.com',
    },
    document: {
      title: 'python - 抖音搜索',
      body: {},
      documentElement: {},
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'video' ? [bgRecVideo, activeSearchVideo, offscreenPreloadVideo] : []),
      elementFromPoint: () => activeSearchVideo,
    },
    URLSearchParams,
  };
  dySandbox.window.document = dySandbox.document;
  dySandbox.window.location = dySandbox.location;

  const dyDomResult = await vm.runInNewContext(downloader.buildDomExtractionScript('douyin'), dySandbox);
  assert.equal(dyDomResult.title, '搜索页正在播放的Python教程 #编程');
  assert.equal(dyDomResult.author, '代码导师');
  assert.equal(dyDomResult.videoUrl, 'https://v26-web.douyinvod.com/active_search_fiber_1080p.mp4');
  assert.equal(dyDomResult.canonicalUrl, 'https://www.douyin.com/video/7455555555555555555');
  assert.ok(
    dyDomResult.inactiveVideoUrls.includes('https://v26-web.douyinvod.com/bg_recommend_stale.mp4'),
    'Paused background recommendation video must be recorded in inactiveVideoUrls'
  );
  assert.ok(
    dyDomResult.inactiveVideoUrls.includes('https://v26-web.douyinvod.com/offscreen_next_preload.mp4'),
    'Offscreen preloaded next video must be recorded in inactiveVideoUrls'
  );

  // 2. Kuaishou Unlogged-in (/brilliant) with window.__APOLLO_STATE__ and blob: video
  const ksActiveVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    currentTime: 2.1,
    duration: 45.2,
    currentSrc: 'blob:https://www.kuaishou.com/ks-mse-blob',
    src: 'blob:https://www.kuaishou.com/ks-mse-blob',
    poster: 'https://tx2.a.kwimgs.com/upic/2026/10/28/cover_ks_active_key.jpg',
    getBoundingClientRect: () => ({ left: 80, top: 40, right: 1120, bottom: 760, width: 1040, height: 720 }),
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => true,
    parentElement: null,
  };

  const ksSandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __APOLLO_STATE__: {
        defaultClient: {
          'VisionVideoDetailPhoto:3xKsPhotoActive123': {
            id: '3xKsPhotoActive123',
            caption: '快手未登录精彩推荐真实视频标题',
            coverUrl: 'https://tx2.a.kwimgs.com/upic/2026/10/28/cover_ks_active_key.jpg',
            photoUrl: 'https://txmov2.a.kwimgs.com/upic/2026/10/28/ks_apollo_hd_stream.mp4',
            duration: 45200,
          },
          'VisionVideoDetailPhoto:3xKsPhotoPreload999': {
            id: '3xKsPhotoPreload999',
            caption: '预加载的下一个快手视频',
            coverUrl: 'https://tx2.a.kwimgs.com/upic/2026/10/28/other_cover.jpg',
            photoUrl: 'https://txmov2.a.kwimgs.com/upic/2026/10/28/ks_preload_next.mp4',
            duration: 12000,
          },
        },
      },
    },
    location: {
      href: 'https://www.kuaishou.com/brilliant',
      pathname: '/brilliant',
      search: '',
      hostname: 'www.kuaishou.com',
    },
    document: {
      title: '快手 - 精彩推荐',
      body: {},
      documentElement: {},
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'video' ? [ksActiveVideo] : []),
      elementFromPoint: () => ksActiveVideo,
    },
    URLSearchParams,
  };
  ksSandbox.window.document = ksSandbox.document;
  ksSandbox.window.location = ksSandbox.location;

  const ksDomResult = await vm.runInNewContext(downloader.buildDomExtractionScript('kuaishou'), ksSandbox);
  assert.equal(ksDomResult.title, '快手未登录精彩推荐真实视频标题');
  assert.equal(ksDomResult.videoUrl, 'https://txmov2.a.kwimgs.com/upic/2026/10/28/ks_apollo_hd_stream.mp4');
  assert.equal(ksDomResult.canonicalUrl, 'https://www.kuaishou.com/short-video/3xKsPhotoActive123');
});

test('Regression: normalizeWatermarkFreeVideoUrl strips adjacent bytestart and byteend parameters completely', () => {
  const rawUrl = 'https://v26-web.douyinvod.com/abc/video.mp4?bytestart=0&byteend=512000&line=0';
  const cleaned = normalizeWatermarkFreeVideoUrl(rawUrl, 'douyin');
  assert.equal(
    cleaned,
    'https://v26-web.douyinvod.com/abc/video.mp4?line=0',
    'Must strip both bytestart and byteend even when adjacent'
  );

  const onlyRangeUrl = 'https://txmov2.a.kwimgs.com/upic/2026/10/28/video.mp4?bytestart=0&byteend=655359';
  assert.equal(
    normalizeWatermarkFreeVideoUrl(onlyRangeUrl, 'kuaishou'),
    'https://txmov2.a.kwimgs.com/upic/2026/10/28/video.mp4',
    'Must strip trailing ? when only bytestart and byteend were present'
  );
});

test('Regression: Same-route modal transition (/search/cat -> /search/cat?modal_id=...) and MP4 moov tail probe preload protection', async () => {
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  storage.updateSettings({ platformSetupCompleted: true });
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  pm.switchPlatform('douyin');
  const dyView = pm.getPlatformView('douyin');

  // User clicks a video on /search/cat: stream starts at t-400ms while URL is still /search/cat,
  // then at t-350ms history.pushState updates URL to /search/cat?modal_id=7488888888888888888.
  await dyView.webContents.loadURL('https://www.douyin.com/search/cat?modal_id=7488888888888888888');
  const now = Date.now();

  // Stale recommendation stream from /
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/stale_root_recommend.mp4',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 9200000,
    timestamp: now - 5000,
    pageUrl: 'https://www.douyin.com/',
    isInitialPreloadSegment: false,
    isActivelyStreaming: true,
    hitCount: 5,
  });

  // Active video stream initiated on /search/cat right before ?modal_id= was pushed
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/search_clicked_active_video.mp4?bytestart=0&byteend=512000',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 512000,
    timestamp: now - 400,
    pageUrl: 'https://www.douyin.com/search/cat',
    isInitialPreloadSegment: true,
    isActivelyStreaming: false,
    hitCount: 1,
  });
  // Second sequential playback chunk (bytes 512001-2512000) promotes active video to isActivelyStreaming
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/search_clicked_active_video.mp4?bytestart=512001&byteend=2512000',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 2000000,
    timestamp: now - 300,
    pageUrl: 'https://www.douyin.com/search/cat?modal_id=7488888888888888888',
    isInitialPreloadSegment: false,
    isActivelyStreaming: true,
    hitCount: 1,
  });

  // Preloaded N+1 video sends 2 small range probes: initial 200KB + tail MP4 moov atom probe (64KB at end of 10MB file)
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/preload_next_video_N_plus_1.mp4?bytestart=0&byteend=200000',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 200000,
    timestamp: now - 120,
    pageUrl: 'https://www.douyin.com/search/cat?modal_id=7488888888888888888',
    isInitialPreloadSegment: true,
    isActivelyStreaming: false,
    hitCount: 1,
  });
  downloader.recordSniffedStream('douyin', {
    url: 'https://v26-web.douyinvod.com/preload_next_video_N_plus_1.mp4?bytestart=9950000&byteend=9999999',
    kind: 'video',
    contentType: 'video/mp4',
    contentLength: 50000,
    timestamp: now - 50,
    pageUrl: 'https://www.douyin.com/search/cat?modal_id=7488888888888888888',
    isInitialPreloadSegment: true,
    isActivelyStreaming: false,
    hitCount: 1,
  });

  dyView.webContents.mockDomResult = {
    title: '搜索点击的猫咪视频',
    videoUrl: '',
    activeMediaId: '7488888888888888888',
  };

  const sniffed = await downloader.sniffCurrentMedia();
  assert.equal(
    sniffed.videoUrl,
    'https://v26-web.douyinvod.com/search_clicked_active_video.mp4',
    'Must select active video across same-route modal transition and strip bytestart/byteend without promoting 2-probe preload N+1'
  );
});

test('Regression (VM Sandbox): Douyin inner video-player-container trap & multi-aweme fiber scoring + Kuaishou merged Apollo/Vue3/Atlas + Xiaohongshu Vue modal', async () => {
  const vm = require('node:vm');
  const tmpDir = getTempDir();
  const storage = new StorageManager(path.join(tmpDir, 'storage.json'));
  const win = new MockBrowserWindow();
  const sessionMgr = new MockSessionManager();
  const pm = new PlatformManager(win, sessionMgr, storage);
  const downloader = new MediaDownloader(win, pm, sessionMgr, {
    binDir: path.join(tmpDir, 'bin'),
    downloadDir: path.join(tmpDir, 'downloads'),
    minManualIntervalMs: 5,
  });

  // 1. Douyin: <video> is inside [data-e2e="video-player-container"] which is a child of [data-e2e="feed-active-video"],
  // while [data-e2e="video-desc"] is in a sibling .video-info-detail inside [data-e2e="feed-active-video"].
  // And the parent React Fiber holds an array of 3 aweme items [item0, item1 (active), item2 (preload)].
  const descEl = { textContent: '我喜欢的第二个视频真实文案 #收藏' };
  const authorEl = { textContent: '@宝藏博主' };
  const innerPlayerContainer = {
    __reactFiber$inner: {
      memoizedState: {
        memoizedState: {
          current: {
            awemeList: [
              {
                aweme_id: '7400000000000000001',
                desc: '列表里的第一个旧视频',
                author: { nickname: '路人甲' },
                video: { play_addr: { url_list: ['https://v26-web.douyinvod.com/item1_old.mp4'] } },
              },
              {
                aweme_id: '7400000000000000002',
                desc: '我喜欢的第二个视频真实文案 #收藏',
                author: { nickname: '宝藏博主' },
                video: { play_addr: { uri: 'v0d00fg10000active2', url_list: ['https://v26-web.douyinvod.com/item2_active_liked.mp4'] } },
              },
              {
                aweme_id: '7400000000000000003',
                desc: '预加载的第三个视频',
                author: { nickname: '路人丙' },
                video: { play_addr: { url_list: ['https://v26-web.douyinvod.com/item3_preload.mp4'] } },
              },
            ],
          },
        },
        next: null,
      },
      return: null,
    },
    querySelector: () => null,
    querySelectorAll: () => [likedVideo],
  };

  const outerFeedActiveSlide = {
    getAttribute: (attr) => (attr === 'data-e2e-vid' ? '7400000000000000002' : null),
    querySelector: (sel) => {
      if (sel.includes('video-player-container')) return innerPlayerContainer;
      if (sel.includes('video-desc')) return descEl;
      if (sel.includes('video-author-name')) return authorEl;
      return null;
    },
    querySelectorAll: (sel) => (sel === 'video' ? [likedVideo] : []),
    contains: () => true,
    parentElement: null,
  };
  innerPlayerContainer.parentElement = outerFeedActiveSlide;

  const likedVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    currentTime: 1.5,
    duration: 28,
    currentSrc: 'blob:https://www.douyin.com/liked-blob',
    src: 'blob:https://www.douyin.com/liked-blob',
    poster: '',
    getBoundingClientRect: () => ({ left: 120, top: 60, right: 1120, bottom: 760, width: 1000, height: 700 }),
    querySelectorAll: () => [],
    closest: (sel) => {
      // Simulate real browser Element.closest(): if selector list includes inner video-player-container AND outer feed-active-video,
      // real browser returns innerPlayerContainer because it is the closer ancestor!
      if (sel.includes('video-player-container')) return innerPlayerContainer;
      if (sel.includes('feed-active-video') || sel.includes('data-e2e-vid')) return outerFeedActiveSlide;
      return null;
    },
    contains: () => false,
    parentElement: innerPlayerContainer,
  };

  const dyLikedSandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    },
    location: {
      href: 'https://www.douyin.com/user/self?showTab=like',
      pathname: '/user/self',
      search: '?showTab=like',
      hostname: 'www.douyin.com',
    },
    document: {
      title: '抖音',
      body: {},
      documentElement: {},
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'video' ? [likedVideo] : []),
      elementFromPoint: () => descEl,
    },
    URLSearchParams,
  };
  dyLikedSandbox.window.document = dyLikedSandbox.document;
  dyLikedSandbox.window.location = dyLikedSandbox.location;

  const dyLikedRes = await vm.runInNewContext(downloader.buildDomExtractionScript('douyin'), dyLikedSandbox);
  assert.equal(dyLikedRes.activeMediaId, '7400000000000000002');
  assert.equal(dyLikedRes.title, '我喜欢的第二个视频真实文案 #收藏');
  assert.equal(dyLikedRes.author, '宝藏博主');
  assert.equal(dyLikedRes.videoUrl, 'https://v26-web.douyinvod.com/item2_active_liked.mp4');
  assert.ok(dyLikedRes.activeMediaHints.includes('v0d00fg10000active2'), 'Must record video play_addr.uri in activeMediaHints');
  assert.ok(
    dyLikedRes.inactiveVideoUrls.includes('https://v26-web.douyinvod.com/item1_old.mp4') &&
      dyLikedRes.inactiveVideoUrls.includes('https://v26-web.douyinvod.com/item3_preload.mp4'),
    'Non-winning aweme items in the same list fiber must be blacklisted in inactiveVideoUrls'
  );

  // 2. Kuaishou: SSR __APOLLO_STATE__.defaultClient has old item, while live __APOLLO_CLIENT__.cache.extract() has new scrolled item,
  // and cover URL uses a different CDN host (ali2.a.kwimgs.com vs tx2.a.kwimgs.com) with the same file key.
  const ksScrolledVideo = {
    paused: false,
    ended: false,
    readyState: 4,
    currentTime: 3.0,
    duration: 31.0,
    currentSrc: 'blob:https://www.kuaishou.com/scrolled-blob',
    src: 'blob:https://www.kuaishou.com/scrolled-blob',
    poster: 'https://ali2.a.kwimgs.com/upic/2026/10/28/ks_unique_cover_filekey_888.jpg?tag=1',
    getBoundingClientRect: () => ({ left: 80, top: 40, right: 1120, bottom: 760, width: 1040, height: 720 }),
    querySelectorAll: () => [],
    closest: () => null,
    contains: () => true,
    parentElement: null,
  };

  const ksMergedSandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __APOLLO_STATE__: {
        defaultClient: {
          'VisionVideoDetailPhoto:ssrOld111': {
            id: 'ssrOld111',
            caption: '首屏SSR旧视频',
            coverUrl: 'https://tx2.a.kwimgs.com/upic/2026/10/28/old_ssr_cover_111.jpg',
            photoUrl: 'https://txmov2.a.kwimgs.com/upic/2026/10/28/old_ssr_video.mp4',
            duration: 15000,
          },
        },
      },
      __APOLLO_CLIENT__: {
        cache: {
          extract: () => ({
            'VisionVideoDetailPhoto:liveScrolled888': {
              id: 'liveScrolled888',
              caption: '下滑后新加载的快手精彩视频',
              coverUrl: 'https://tx2.a.kwimgs.com/upic/2026/10/28/ks_unique_cover_filekey_888.webp',
              photoUrl: 'https://txmov2.a.kwimgs.com/upic/2026/10/28/live_scrolled_888.mp4',
              duration: 31000,
            },
          }),
        },
      },
    },
    location: {
      href: 'https://www.kuaishou.com/brilliant',
      pathname: '/brilliant',
      search: '',
      hostname: 'www.kuaishou.com',
    },
    document: {
      title: '快手 - 精彩推荐',
      body: {},
      documentElement: {},
      querySelector: () => null,
      querySelectorAll: (sel) => (sel === 'video' ? [ksScrolledVideo] : []),
      elementFromPoint: () => ksScrolledVideo,
    },
    URLSearchParams,
  };
  ksMergedSandbox.window.document = ksMergedSandbox.document;
  ksMergedSandbox.window.location = ksMergedSandbox.location;

  const ksMergedRes = await vm.runInNewContext(downloader.buildDomExtractionScript('kuaishou'), ksMergedSandbox);
  assert.equal(ksMergedRes.title, '下滑后新加载的快手精彩视频');
  assert.equal(ksMergedRes.videoUrl, 'https://txmov2.a.kwimgs.com/upic/2026/10/28/live_scrolled_888.mp4');
  assert.ok(ksMergedRes.inactiveVideoUrls.includes('https://txmov2.a.kwimgs.com/upic/2026/10/28/old_ssr_video.mp4'));

  // 3. Xiaohongshu: stale noteDetailMap entry vs live Vue 3 component on #noteContainer
  const xhsModalEl = {
    __vueParentComponent: {
      setupState: {
        note: {
          value: {
            noteId: '672000000000000000000002',
            title: '小红书搜索弹窗当前打开的新笔记',
            user: { nickname: '穿搭达人' },
            video: { consumer: { originVideoKey: 'spectrum/new_modal_xhs_origin_key.mp4' } },
          },
        },
      },
      parent: null,
    },
    querySelector: (sel) => {
      if (sel.includes('detail-title')) return { textContent: '小红书搜索弹窗当前打开的新笔记' };
      return null;
    },
    querySelectorAll: () => [],
  };

  const xhsSandbox = {
    window: {
      innerWidth: 1280,
      innerHeight: 800,
      getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
      __INITIAL_STATE__: {
        note: {
          noteDetailMap: {
            staleNote111: {
              note: {
                noteId: 'staleNote111',
                title: '之前关闭的旧笔记',
                video: { consumer: { originVideoKey: 'spectrum/stale_old_note.mp4' } },
              },
            },
          },
        },
      },
    },
    location: {
      href: 'https://www.xiaohongshu.com/search_result?keyword=ootd',
      pathname: '/search_result',
      search: '?keyword=ootd',
      hostname: 'www.xiaohongshu.com',
    },
    document: {
      title: '小红书',
      body: {},
      documentElement: {},
      querySelector: (sel) => (sel.includes('#noteContainer') ? xhsModalEl : null),
      querySelectorAll: () => [],
    },
    URLSearchParams,
  };
  xhsSandbox.window.document = xhsSandbox.document;
  xhsSandbox.window.location = xhsSandbox.location;

  const xhsRes = await vm.runInNewContext(downloader.buildDomExtractionScript('xiaohongshu'), xhsSandbox);
  assert.equal(xhsRes.activeMediaId, '672000000000000000000002');
  assert.equal(xhsRes.title, '小红书搜索弹窗当前打开的新笔记');
  assert.equal(xhsRes.videoUrl, 'https://sns-video-bd.xhscdn.com/spectrum/new_modal_xhs_origin_key.mp4');
});
