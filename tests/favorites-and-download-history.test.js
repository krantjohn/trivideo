const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const EventEmitter = require('node:events');

class MockWC extends EventEmitter {
  constructor() { super(); this.loadedUrls = []; this.mockDomResult = null; this.scriptResult = undefined; }
  setAudioMuted() {} send() {}
  executeJavaScript(script) { return Promise.resolve(this.scriptResult); }
  loadURL(u) { this.loadedUrls.push(u); return Promise.resolve(); }
  setWindowOpenHandler() {} canGoBack() { return true; } isLoading() { return false; }
  getURL() { return this.loadedUrls[this.loadedUrls.length - 1] || ''; }
  getTitle() { return 'Mock Title'; } isDestroyed() { return false; } goBack() {} reload() {} stop() {}
  setBackgroundThrottling() {}
}
class MockView {
  constructor() { this.webContents = new MockWC(); this.bounds = { x: 0, y: 0, width: 800, height: 600 }; this.visible = true; }
  setBounds(b) { this.bounds = b; } getBounds() { return this.bounds; } setVisible(v) { this.visible = v; }
}
class MockWin extends EventEmitter {
  constructor() {
    super();
    this.contentView = { children: [], addChildView(v) { if (!this.children.includes(v)) this.children.push(v); }, removeChildView(v) { this.children = this.children.filter((x) => x !== v); } };
    this.webContents = new MockWC();
  }
  isMaximized() { return false; } isFullScreen() { return false; } getContentBounds() { return { x: 0, y: 0, width: 1440, height: 900 }; } isDestroyed() { return false; }
}

let lastOpenedPath = '';
const mockElectron = {
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  BrowserWindow: MockWin,
  WebContentsView: MockView,
  shell: {
    openExternal() {}, showItemInFolder() {}, openPath: async (p) => { lastOpenedPath = p; return ''; },
  },
  session: { fromPartition: () => ({ setPermissionRequestHandler() {} }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
};
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: mockElectron,
};

const { StorageManager } = require('../dist/main/storage');
const { PlatformManager } = require('../dist/main/platform-manager');
const { MediaDownloader } = require('../dist/main/media-downloader');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'trivideo-favhist-'));
}

function mockSessionManager() {
  return {
    getSession: () => ({ cookies: { get: async () => [] }, webRequest: { onResponseStarted() {} } }),
    onSessionCreated() {},
  };
}

test('Download History: persists across StorageManager reload, deduplicates by id, caps at 100, supports remove & clear', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'storage.json');
  const st = new StorageManager(file);

  const rec = {
    id: 'dl-1', title: '测试下载视频', platform: 'douyin', type: 'video', engine: 'engine-a',
    status: 'error', percent: 45, statusText: '下载失败', error: '连接中断',
    outputDir: dir, createdAt: Date.now(), finishedAt: Date.now(),
    videoUrl: 'https://cdn.example.com/a.mp4', pageUrl: 'https://www.douyin.com/video/1234567890123456789',
  };
  st.upsertDownloadHistory(rec);
  assert.equal(st.getDownloadHistory().length, 1);

  // Reload from disk (simulates app restart)
  const st2 = new StorageManager(file);
  const loaded = st2.getDownloadHistory();
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, 'dl-1');
  assert.equal(loaded[0].error, '连接中断');

  // Cap at 100 records
  for (let i = 2; i <= 130; i++) {
    st2.upsertDownloadHistory({ ...rec, id: `dl-${i}` });
  }
  assert.equal(st2.getDownloadHistory().length, 100);

  assert.equal(st2.removeDownloadHistoryItem('dl-130'), true);
  assert.equal(st2.getDownloadHistory().length, 99);
  st2.clearDownloadHistory();
  assert.equal(st2.getDownloadHistory().length, 0);
});

test('Download History: completed download records sizeBytes & openDownloadedFile opens existing file', async () => {
  const dir = tmpDir();
  const st = new StorageManager(path.join(dir, 'storage.json'));
  st.updateSettings({ platformSetupCompleted: true });
  const win = new MockWin();
  const pm = new PlatformManager(win, mockSessionManager(), st);
  const dl = new MediaDownloader(win, pm, mockSessionManager(), {
    binDir: path.join(dir, 'bin'), downloadDir: path.join(dir, 'dl'), minManualIntervalMs: 5, storageManager: st,
  });

  // Seed a completed task through real download from local HTTP server
  const http = require('http');
  const payload = Buffer.alloc(32 * 1024, 0x41);
  const srv = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': String(payload.length) });
    res.end(payload);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}/a.mp4`;
  try {
    const t = await dl.startMediaDownload({
      type: 'video',
      sniffedInfo: {
        platform: 'douyin', paneId: 'pane-1', paneLabel: 'p', pageUrl: 'https://www.douyin.com/video/1234567890123456789',
        title: '历史测试视频', hasVideo: true, hasAudio: true, hasImages: false, isImagePost: false,
        videoUrl: url, imageUrls: [], engineRecommended: 'engine-a', sniffTimestamp: Date.now(),
      },
    });
    assert.equal(t.status, 'completed');
    const hist = dl.getDownloadHistory();
    assert.equal(hist.length, 1);
    assert.equal(hist[0].status, 'completed');
    assert.equal(hist[0].sizeBytes, payload.length);

    lastOpenedPath = '';
    const opened = await dl.openDownloadedFile(hist[0].outputPath);
    assert.equal(opened, true);
    assert.equal(lastOpenedPath, hist[0].outputPath);

    // Opening a non-existent file returns false and does not crash
    const openedMissing = await dl.openDownloadedFile(path.join(dir, 'does-not-exist.mp4'));
    assert.equal(openedMissing, false);
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test('Bookmark Metadata Extraction: canonical video URL from real DOM/URL script on Douyin, Bilibili, Xiaohongshu, YouTube, Kuaishou', async () => {
  const st = new StorageManager(path.join(tmpDir(), 's.json'));
  st.updateSettings({ platformSetupCompleted: true, lastPlatform: 'douyin' });
  const pm = new PlatformManager(new MockWin(), mockSessionManager(), st);

  const cases = [
    {
      platform: 'douyin',
      rawUrl: 'https://www.douyin.com/?recommend=1&modal_id=7412345678901234567',
      expectedUrl: 'https://www.douyin.com/video/7412345678901234567',
      scriptResult: {
        title: '测试抖音标题', canonical: 'https://www.douyin.com/video/7412345678901234567',
        cover: 'https://p3.douyinpic.com/cover.jpg', author: '测试作者', duration: '1:30', playing: true,
      },
    },
    {
      platform: 'bilibili',
      rawUrl: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
      scriptResult: {
        title: 'B站测试视频', canonical: 'https://www.bilibili.com/video/BV1xx411c7mD?p=2',
        cover: 'https://i0.hdslb.com/cover.jpg', author: 'UP主', duration: '05:12', playing: true,
      },
    },
    {
      platform: 'xiaohongshu',
      rawUrl: 'https://www.xiaohongshu.com/explore/66aabbcc1122334455667788',
      scriptResult: {
        title: '小红书笔记标题', canonical: 'https://www.xiaohongshu.com/explore/66aabbcc1122334455667788',
        cover: 'https://sns-webpic-qc.xhscdn.com/a.jpg', author: '博主昵称', duration: '', playing: false,
      },
    },
  ];

  for (const c of cases) {
    // Run the real script logic in a minimal fake DOM to validate URL canonicalization regexes
    pm.switchPlatform(c.platform);
    const v = pm.platformViews.getRaw(c.platform);
    v.webContents.loadURL(c.rawUrl);
    v.webContents.scriptResult = c.scriptResult;
    const meta = await pm.extractActivePageMeta();
    assert.equal(meta.url, c.expectedUrl || c.scriptResult.canonical);
    assert.equal(meta.platform, c.platform);
  }

  // Execute the inner IIFE script with a mocked DOM sandbox for Douyin modal_id -> canonical URL
  pm.switchPlatform('douyin');
  const dyView = pm.platformViews.getRaw('douyin');
  dyView.webContents.loadURL('https://www.douyin.com/?recommend=1&modal_id=7412345678901234567');
  // Capture script passed to executeJavaScript
  let capturedScript = '';
  dyView.webContents.executeJavaScript = (code) => { capturedScript = code; return Promise.resolve(null); };
  await pm.extractActivePageMeta();
  assert.ok(!capturedScript.includes('\\\\d'), 'Regex backslashes inside template literal must not be double-escaped incorrectly');

  // Extract inner IIFE body and run it in VM with fake window/document for douyin modal_id
  const scriptText = capturedScript.trim();
  assert.ok(scriptText.startsWith('(() => {') && scriptText.endsWith('})()'));
  const fakeDoc = {
    querySelector: () => null,
    querySelectorAll: () => [],
    title: '抖音标题 - 抖音',
  };
  const fakeWindow = { innerHeight: 800 };
  const sandbox = {
    window: fakeWindow,
    document: fakeDoc,
    location: { href: 'https://www.douyin.com/?modal_id=7412345678901234567', search: '?modal_id=7412345678901234567', origin: 'https://www.douyin.com', hostname: 'www.douyin.com', pathname: '/' },
    URLSearchParams,
    Array, Math, Number, String, Boolean, isFinite, JSON,
  };
  // Note: script uses .replace(/^@/...) and split(/[?&#]/) — verify zero SyntaxError by compiling it in vm!
  const vmResult = vm.runInNewContext(scriptText, sandbox);
  assert.equal(vmResult.pageUrl, 'https://www.douyin.com/?modal_id=7412345678901234567');
  assert.equal(pm.buildCanonicalBookmarkUrl(vmResult.pageUrl, 'douyin', vmResult.domModalId), 'https://www.douyin.com/video/7412345678901234567');
  assert.equal(pm.buildCanonicalBookmarkUrl('https://www.bilibili.com/video/BV1xx411c7mD?p=3', 'bilibili'), 'https://www.bilibili.com/video/BV1xx411c7mD?p=3');
  assert.equal(pm.buildCanonicalBookmarkUrl('https://www.xiaohongshu.com/explore/66aabbcc1122334455667788?x=1', 'xiaohongshu'), 'https://www.xiaohongshu.com/explore/66aabbcc1122334455667788');
  assert.equal(pm.buildCanonicalBookmarkUrl('https://www.youtube.com/shorts/abcdefghijk', 'youtube'), 'https://www.youtube.com/watch?v=abcdefghijk');
  assert.equal(pm.buildCanonicalBookmarkUrl('https://www.kuaishou.com/?photoId=3xabc123', 'kuaishou'), 'https://www.kuaishou.com/short-video/3xabc123');

  // Open bookmark in specific platform (must navigate douyin view even when active is bilibili)
  pm.switchPlatform('bilibili');
  pm.openUrlInPlatform('douyin', 'https://www.douyin.com/video/7412345678901234567');
  const dyV = pm.platformViews.getRaw('douyin');
  assert.equal(dyV.webContents.loadedUrls[dyV.webContents.loadedUrls.length - 1], 'https://www.douyin.com/video/7412345678901234567');
  assert.equal(pm.getActivePlatform(), 'douyin');
});

test('Bookmark Storage: adding same URL twice deduplicates instead of creating duplicates', () => {
  const st = new StorageManager(path.join(tmpDir(), 's.json'));
  st.addBookmark({ platform: 'douyin', title: '旧标题', url: 'https://www.douyin.com/video/123' });
  st.addBookmark({ platform: 'douyin', title: '新标题', url: 'https://www.douyin.com/video/123' });
  assert.equal(st.getBookmarks().filter((b) => b.url === 'https://www.douyin.com/video/123').length, 1);
  assert.equal(st.getBookmarks().find((b) => b.url === 'https://www.douyin.com/video/123').title, '新标题');
});

test('Bookmark DOM script: Douyin immersive feed (no modal_id in URL) resolves active slide data-e2e-vid to /video/{id}', async () => {
  const st = new StorageManager(path.join(tmpDir(), 's.json'));
  st.updateSettings({ platformSetupCompleted: true, lastPlatform: 'douyin' });
  const pm = new PlatformManager(new MockWin(), mockSessionManager(), st);
  pm.loadInitialViews();
  const dyView = pm.platformViews.getRaw('douyin');
  dyView.webContents.loadURL('https://www.douyin.com/?recommend=1');
  let capturedScript = '';
  dyView.webContents.executeJavaScript = (code) => { capturedScript = code; return Promise.resolve(null); };
  await pm.extractActivePageMeta();

  const fakeVideo = {
    getBoundingClientRect: () => ({ width: 800, height: 600, top: 50, bottom: 650, left: 240, right: 1040 }),
    paused: false, readyState: 4, poster: '', duration: 60,
    closest: (sel) => sel.includes('feed-item') ? feedItemEl : null,
    parentElement: null,
  };
  const feedItemEl = {
    getAttribute: (n) => n === 'data-e2e-vid' ? '7721689882287983898' : null,
    querySelector: () => null,
    querySelectorAll: () => [],
    parentElement: null,
  };
  fakeVideo.parentElement = feedItemEl;
  const fakeDoc = {
    title: '测试推荐视频 - 抖音',
    querySelector: (sel) => {
      if (sel.includes('og:image')) return null;
      if (sel.includes('og:title')) return { getAttribute: () => '第17集：好剧推荐' };
      if (sel.includes('slideList') || sel.includes('feed-active-video')) return feedItemEl;
      return null;
    },
    querySelectorAll: (sel) => sel === 'video' ? [fakeVideo] : [],
  };
  const sandbox = {
    window: { innerHeight: 800, innerWidth: 1200 },
    document: fakeDoc,
    location: { href: 'https://www.douyin.com/?recommend=1', search: '?recommend=1', origin: 'https://www.douyin.com', hostname: 'www.douyin.com', pathname: '/' },
    URLSearchParams, Array, Math, Number, String, Boolean, isFinite, JSON,
  };
  const res = vm.runInNewContext(capturedScript.trim(), sandbox);
  assert.equal(res.domModalId, '7721689882287983898');
  assert.equal(pm.buildCanonicalBookmarkUrl(res.pageUrl, 'douyin', res.domModalId), 'https://www.douyin.com/video/7721689882287983898');
});
