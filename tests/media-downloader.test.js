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
  normalizeWatermarkFreeVideoUrl,
  normalizeHighResImageUrl,
  classifyNetworkMediaUrl,
  formatNetscapeCookieFile,
  sanitizeFilename,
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
  assert.equal(xhsImgClean, 'https://ci.xiaohongshu.com/notes_pre_post/1040g00831abcdef1234567890?imageView2/2/w/format/png');

  // 4. Bilibili Dynamic / Opus @... suffix stripping
  const biliImgRaw = 'https://i0.hdslb.com/bfs/new_dyn/987654321abcdef.jpg@518w_518h_1e_1c.webp';
  const biliImgClean = normalizeHighResImageUrl(biliImgRaw, 'bilibili');
  assert.equal(biliImgClean, 'https://i0.hdslb.com/bfs/new_dyn/987654321abcdef.jpg');

  // 5. Kuaishou atlas thumbnail query stripping
  const ksImgRaw = 'https://tx2.a.yximgs.com/ufile/atlas/NTIxMjM0_0.webp?clientCacheKey=3x123_b.jpg';
  const ksImgClean = normalizeHighResImageUrl(ksImgRaw, 'kuaishou');
  assert.equal(ksImgClean, 'https://tx2.a.yximgs.com/ufile/atlas/NTIxMjM0_0.webp');
});

test('Engine A Helpers: UI Icon & Avatar Filter accurately rejects icons and keeps real post images', () => {
  assert.equal(isUiIconOrAvatarUrl('https://i0.hdslb.com/bfs/face/member_avatar.jpg'), true);
  assert.equal(isUiIconOrAvatarUrl('https://p3.douyinpic.com/aweme/100x100/user_avatar.jpeg'), true);
  assert.equal(isUiIconOrAvatarUrl('https://www.xiaohongshu.com/favicon.ico'), true);
  assert.equal(isUiIconOrAvatarUrl('data:image/svg+xml;base64,PHN2Zz4='), true);

  assert.equal(isUiIconOrAvatarUrl('https://i0.hdslb.com/bfs/new_dyn/highres_artwork.png'), false);
  assert.equal(isUiIconOrAvatarUrl('https://sns-webpic-qc.xhscdn.com/2026/notes_pre_post/1040g00831abcdef1234567890'), false);
  assert.equal(isUiIconOrAvatarUrl('https://p3-pc-sign.douyinpic.com/tos-cn-i-0813/aweme-images-hd.webp'), false);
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

test('End-to-End Local Download: Engine A Video (.mp4), Audio (.m4a), and High-Res Images (.png) + Anti-Scraping Guard', async () => {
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
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/video.mp4')) {
      res.writeHead(200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(fakeVideoPayload.length),
      });
      res.end(fakeVideoPayload);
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

    // 3. Test High-Res Image Album Save (.png)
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

    // 4. Test Anti-Scraping Guard: Reject batch array input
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
  assert.ok(modalCode.includes('下载无水印视频'), 'DownloadModal must include "下载无水印视频" button');
  assert.ok(modalCode.includes('仅提取音频'), 'DownloadModal must include "仅提取音频" button');
  assert.ok(modalCode.includes('保存高清图片'), 'DownloadModal must include "保存高清图片" button');
  assert.ok(modalCode.includes('图文高亮'), 'DownloadModal must highlight image button when image post is detected');
  assert.ok(modalCode.includes('一键打开所在文件夹'), 'DownloadProgressBar must support "一键打开所在文件夹"');
  assert.ok(appCode.includes('<DownloadModal'), 'App.tsx must mount DownloadModal');
  assert.ok(appCode.includes('<DownloadProgressBar'), 'App.tsx must mount non-blocking DownloadProgressBar');
});

