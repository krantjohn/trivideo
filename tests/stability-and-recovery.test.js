const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const EventEmitter = require('node:events');

function getTempStoragePath(prefix = 'trivideo-stability') {
  const tmpDir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  return path.join(tmpDir, 'storage.json');
}

class MockWebContents extends EventEmitter {
  constructor() {
    super();
    this.audioMuted = false;
    this.loadedUrls = [];
    this.insertedCss = [];
    this.destroyed = false;
    this.closed = false;
    this.crashed = false;
    this.invalidated = 0;
  }
  setAudioMuted(val) { this.audioMuted = val; }
  isAudioMuted() { return this.audioMuted; }
  send(channel, ...args) { this.emit(channel, ...args); }
  executeJavaScript() { return Promise.resolve(); }
  insertCSS(css) {
    this.insertedCss.push(css);
    return Promise.resolve();
  }
  loadURL(url) {
    if (this.destroyed) return Promise.reject(new Error('destroyed'));
    this.loadedUrls.push(url);
    return Promise.resolve();
  }
  setWindowOpenHandler() {}
  canGoBack() { return false; }
  canGoForward() { return false; }
  isLoading() { return false; }
  getURL() { return this.loadedUrls[this.loadedUrls.length - 1] || ''; }
  getTitle() { return 'Mock Title'; }
  isDestroyed() { return this.destroyed; }
  isCrashed() { return this.crashed; }
  close() {
    this.closed = true;
    this.destroyed = true;
  }
  invalidate() { this.invalidated++; }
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
    this.backgroundColor = '';
  }
  setBounds(b) { this.bounds = b; }
  getBounds() { return this.bounds; }
  setVisible(v) { this.visible = v; }
  setBackgroundColor(c) { this.backgroundColor = c; }
}

class MockContentView {
  constructor() { this.children = []; }
  addChildView(v) { if (!this.children.includes(v)) this.children.push(v); }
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
    this._isMinimized = false;
    this._contentBounds = { x: 0, y: 0, width: 1440, height: 900 };
    this.webContents = new MockWebContents();
  }
  isMaximized() { return this._isMaximized; }
  maximize() { this._isMaximized = true; }
  unmaximize() { this._isMaximized = false; }
  isMinimized() { return this._isMinimized; }
  isFullScreen() { return this._isFullScreen; }
  setFullScreen(val) { this._isFullScreen = val; }
  getContentBounds() { return this._contentBounds; }
  isDestroyed() { return false; }
}

const mockSessions = new Map();
const mockElectron = {
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  BrowserWindow: MockBrowserWindow,
  WebContentsView: MockWebContentsView,
  shell: { openExternal() {} },
  session: {
    fromPartition(name) {
      let s = mockSessions.get(name);
      if (!s) {
        const filters = [];
        s = {
          _filters: filters,
          setUserAgent() {},
          setPermissionRequestHandler() {},
          on() {},
          cookies: { get: async () => [] },
          clearCache: async () => {},
          clearStorageData: async () => {},
          webRequest: {
            onBeforeRequest(filter, handler) {
              filters.push({ filter, handler });
            },
          },
        };
        mockSessions.set(name, s);
      }
      return s;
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
const { SessionManager } = require('../dist/main/session-manager');
const { PlatformManager } = require('../dist/main/platform-manager');

test('Bounds Collapse Guard: setContentBounds, setSplitBounds, setMultiPaneBounds ignore 0x0 and <50px rects', () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({ platformSetupCompleted: true, lastPlatform: 'bilibili' });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  pm.setContentBounds({ x: 68, y: 56, width: 1372, height: 844 });
  const v = pm.platformViews.getRaw('bilibili');
  assert.deepEqual(v.bounds, { x: 68, y: 56, width: 1372, height: 844 });

  // Minimize/transition sends 0x0 bounds -> must be ignored
  pm.setContentBounds({ x: 68, y: 56, width: 0, height: 0 });
  assert.deepEqual(v.bounds, { x: 68, y: 56, width: 1372, height: 844 });
  assert.deepEqual(pm.getPlatformBounds('bilibili'), { x: 68, y: 56, width: 1372, height: 844 });

  // Split bounds collapse also ignored
  pm.setLayoutMode('split');
  pm.setSplitBounds({
    left: { x: 68, y: 94, width: 680, height: 806 },
    right: { x: 756, y: 94, width: 680, height: 806 },
  });
  pm.setSplitBounds({
    left: { x: 68, y: 94, width: 0, height: 0 },
    right: { x: 756, y: 94, width: 10, height: 10 },
  });
  assert.equal(pm.getPlatformBounds(pm.getSplitConfig().leftPlatform).width, 680);
  pm.destroy();
});

test('Detached View Bounds: hidden single-mode and fullscreen views preserve non-zero dimensions offscreen', () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({ platformSetupCompleted: true, lastPlatform: 'bilibili' });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.setContentBounds({ x: 68, y: 56, width: 1372, height: 844 });
  pm.loadInitialViews();

  pm.switchPlatform('douyin');
  const biliView = pm.platformViews.getRaw('bilibili');
  assert.equal(win.contentView.children.includes(biliView), false);
  assert.ok(biliView.bounds.width >= 320 && biliView.bounds.height >= 240, 'Hidden view must keep valid non-zero dimensions');
  assert.equal(biliView.bounds.x, -10000);
  assert.equal(biliView.bounds.y, -10000);
  pm.destroy();
});

test('Crash & GPU Auto-Recovery: render-process-gone recreates visible view cleanly and preserves last URL', async () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({ platformSetupCompleted: true, lastPlatform: 'bilibili' });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  const initialView = pm.platformViews.getRaw('bilibili');
  initialView.webContents.emit('did-navigate', {}, 'https://www.bilibili.com/video/BV1vVWd65ErU');

  // Crash while active & visible
  initialView.webContents.emit('render-process-gone', {}, { reason: 'crashed', exitCode: 1 });
  assert.equal(initialView.webContents.closed, true, 'Dead view must be closed');
  assert.equal(pm.platformViews.getRaw('bilibili'), undefined, 'Dead view removed before setImmediate recreate');

  await new Promise((r) => setImmediate(r));
  const recoveredView = pm.platformViews.getRaw('bilibili');
  assert.ok(recoveredView, 'Visible crashed view must be recreated automatically');
  assert.notEqual(recoveredView, initialView);
  assert.equal(recoveredView.webContents.loadedUrls[0], 'https://www.bilibili.com/video/BV1vVWd65ErU');
  assert.ok(win.contentView.children.includes(recoveredView), 'Recovered view must be attached');

  // GPU crash invalidates & recovers active views
  recoveredView.webContents.crashed = true;
  pm.recoverFromGpuCrash();
  const gpuRecovered = pm.platformViews.getRaw('bilibili');
  assert.ok(gpuRecovered && gpuRecovered !== recoveredView, 'Crashed view after GPU reset must be recreated');
  pm.destroy();
});

test('Idle Background Hibernation: pruneIdleBackgroundViews evicts idle hidden views while restoring URLs on switch', () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'bilibili',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  pm.switchPlatform('douyin');
  const biliViewBefore = pm.platformViews.getRaw('bilibili');
  biliViewBefore.webContents.loadURL('https://www.bilibili.com/video/BV123');
  biliViewBefore.webContents.emit('did-navigate', {}, 'https://www.bilibili.com/video/BV123');
  pm.switchPlatform('kuaishou');

  // Simulate hidden times: bilibili hidden 60s ago, douyin hidden 2s ago
  const now = Date.now();
  pm['viewLastHiddenAt'].set('bilibili', now - 60_000);
  pm['viewLastHiddenAt'].set('douyin', now - 2_000);

  // While modal open, must NOT prune
  pm.setPlatformViewVisible(false);
  assert.equal(pm.pruneIdleBackgroundViews(45_000, 1, 15_000), 0);
  pm.setPlatformViewVisible(true);

  // Prune: bilibili (60s old, 2nd hidden) pruned; douyin (2s old, most recent hidden) stays warm
  const count = pm.pruneIdleBackgroundViews(45_000, 1, 15_000);
  assert.equal(count, 1);
  assert.equal(pm.platformViews.getRaw('bilibili'), undefined);
  assert.ok(pm.platformViews.getRaw('douyin'));

  // Switching back to bilibili restores its last visited URL instead of homeUrl
  pm.switchPlatform('bilibili');
  const restoredBili = pm.platformViews.getRaw('bilibili');
  assert.equal(restoredBili.webContents.loadedUrls[0], 'https://www.bilibili.com/video/BV123');
  pm.destroy();
});

test('Bilibili Responsive CSS & Session Noise Filter: split CSS media-scoped and noise filter attached once', () => {
  mockSessions.clear();
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({ platformSetupCompleted: true, lastPlatform: 'bilibili' });
  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  const ses = mockSessions.get('persist:bilibili');
  assert.ok(ses && ses._filters.length === 1, 'Session noise filter must be attached once');
  assert.ok(ses._filters[0].filter.urls.includes('chrome-extension://*/*'));

  const biliView = pm.platformViews.getRaw('bilibili');
  biliView.webContents.emit('dom-ready');
  assert.equal(biliView.webContents.insertedCss.length, 1);
  assert.ok(biliView.webContents.insertedCss[0].includes('@media (max-width: 1159px)'), 'Split-screen CSS must not alter >=1160px desktop Bilibili layout');
  pm.destroy();
});

test('UI & Main Overlay Guards: SplitView blur/Esc, DownloadModal Esc, App 0x0/focus/blur/Suspense guards', () => {
  const root = path.join(__dirname, '..');
  const mainTs = fs.readFileSync(path.join(root, 'src/main/main.ts'), 'utf8');
  const appTsx = fs.readFileSync(path.join(root, 'src/renderer/App.tsx'), 'utf8');
  const splitTsx = fs.readFileSync(path.join(root, 'src/renderer/components/SplitView.tsx'), 'utf8');
  const dlTsx = fs.readFileSync(path.join(root, 'src/renderer/components/DownloadModal.tsx'), 'utf8');

  assert.ok(mainTs.includes('CalculateNativeWinOcclusion'));
  assert.ok(mainTs.includes("'disable-direct-composition'"), 'Official hyphenated switch must be used to truly disable DirectComposition');
  assert.ok(!mainTs.includes("'disable_direct_composition', '1'"), 'Underscore switch is ignored by Chromium DirectComposition');
  assert.ok(!mainTs.includes("'use-angle', 'gl'"), 'ANGLE OpenGL breaks Windows D3D11VideoDecoder and HEVC playback');
  assert.ok(mainTs.includes("child-process-gone"));
  assert.ok(appTsx.includes('next.width < 100 || next.height < 100'));
  assert.ok(appTsx.includes('handleChromeClickCapture'));
  assert.ok(appTsx.includes('ModalLoadingFallback'));
  assert.ok(!appTsx.includes('<DownloadModal') || !appTsx.split('<DownloadModal')[0].endsWith('<Suspense fallback={null}>\n          '));
  assert.ok(splitTsx.includes("addEventListener('blur', handleMouseUp)"));
  assert.ok(splitTsx.includes("addEventListener('pointercancel', handleMouseUp)"));
  assert.ok(dlTsx.includes("e.key === 'Escape'"));
});

test('WebContentsView Compositor Resilience: opaque backgroundColor and focus/attach invalidation', () => {
  const storage = new StorageManager(getTempStoragePath('trivideo-compositor'));
  storage.updateSettings({ platformSetupCompleted: true, lastPlatform: 'douyin', theme: 'dark' });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  const dyView = pm.platformViews.getRaw('douyin');
  assert.equal(dyView.backgroundColor, '#121316');

  pm.syncThemeBackground('light');
  assert.equal(dyView.backgroundColor, '#f6f7fa');

  const beforeInv = dyView.webContents.invalidated;
  win.emit('focus');
  assert.ok(dyView.webContents.invalidated > beforeInv, 'Window focus must trigger repaint invalidation on visible view');
  pm.destroy();
});

test('Drawer Mode: setDrawerReserveWidth narrows active view bounds without detaching or hiding it', () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({ platformSetupCompleted: true, lastPlatform: 'douyin' });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();
  pm.setContentBounds({ x: 240, y: 56, width: 1200, height: 800 });

  const dyView = pm.platformViews.getRaw('douyin');
  assert.equal(win.contentView.children.includes(dyView), true);
  assert.equal(dyView.bounds.width, 1200);

  pm.setDrawerReserveWidth(416);
  assert.equal(win.contentView.children.includes(dyView), true, 'Drawer must NEVER detach the live video view');
  assert.equal(dyView.visible, true, 'Drawer must NEVER set view invisible');
  assert.equal(dyView.bounds.width, 784, 'Active view width narrows by drawer width (1200 - 416)');

  pm.setDrawerReserveWidth(0);
  assert.equal(dyView.bounds.width, 1200, 'Closing drawer restores exact original width');
  pm.destroy();
});

test('Memory Saver: smart pruning keeps 1 warm platform for 3min, evicts others after 60s', () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'bilibili',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  // Visit douyin then kuaishou -> bilibili hidden first, douyin hidden second (most recent)
  pm.switchPlatform('douyin');
  pm.switchPlatform('kuaishou');
  const now = Date.now();
  pm['viewLastHiddenAt'].set('bilibili', now - 70_000); // hidden 70s ago (older)
  pm['viewLastHiddenAt'].set('douyin', now - 70_000);    // hidden 70s ago too, but more recently than bilibili? No: same -> sort keeps insertion? Let's set explicit order

  pm['viewLastHiddenAt'].set('bilibili', now - 120_000); // 2 min ago
  pm['viewLastHiddenAt'].set('douyin', now - 70_000);     // 70s ago -> more recent than bilibili

  // Smart policy: maxIdleMs=180s, maxWarmHidden=1, overflowGraceMs=60s
  // Sorted by hiddenAt desc: [douyin (70s), bilibili (120s)] -> douyin is warm #1 (threshold 180s, stays), bilibili is #2 (threshold 60s, released)
  const released = pm.pruneIdleBackgroundViews(3 * 60_000, 1, 60_000);
  assert.equal(released, 1);
  assert.equal(pm.platformViews.getRaw('bilibili'), undefined);
  assert.ok(pm.platformViews.getRaw('douyin'), 'Most recent hidden platform (Douyin) stays warm');
  assert.ok(pm.platformViews.getRaw('kuaishou'), 'Active platform stays');

  pm.destroy();
});

test('Memory Saver: suspendForTray releases hidden views even when platformViewVisible is false, and minimize hook works', () => {
  const storage = new StorageManager(getTempStoragePath());
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });
  const win = new MockBrowserWindow();
  const pm = new PlatformManager(win, new SessionManager(), storage, { deferInitialLoad: true });
  pm.loadInitialViews();
  pm.switchPlatform('bilibili');
  assert.ok(pm.platformViews.getRaw('bilibili'));
  assert.ok(pm.platformViews.getRaw('douyin'));

  // Normal active platform visible: suspendForTray releases hidden non-active views
  const res = pm.suspendForTray();
  assert.equal(res.releasedCount, 1);
  assert.equal(pm.platformViews.getRaw('douyin'), undefined, 'Hidden Douyin released on tray suspend');
  assert.ok(pm.platformViews.getRaw('bilibili'), 'Active Bilibili kept');

  // Simulate modal having set platformViewVisible(false) with two views alive
  pm.switchPlatform('douyin');
  pm.setPlatformViewVisible(false);
  const res2 = pm.suspendForTray();
  assert.equal(res2.releasedCount, 1, 'Still releases non-active platforms when platformViewVisible=false');
  assert.equal(pm.platformViews.getRaw('bilibili'), undefined);

  // Test minimize event with memorySaver on
  pm.setPlatformViewVisible(true);
  pm.switchPlatform('kuaishou');
  assert.ok(pm.platformViews.getRaw('douyin'));
  win.emit('minimize');
  assert.equal(pm.platformViews.getRaw('douyin'), undefined, 'Background view released on window minimize');

  // memorySaver=false disables minimize release
  storage.updateSettings({ memorySaver: false });
  pm.switchPlatform('bilibili');
  assert.ok(pm.platformViews.getRaw('kuaishou'));
  win.emit('minimize');
  assert.ok(pm.platformViews.getRaw('kuaishou'), 'memorySaver=false keeps background views');

  // getMemoryUsageInfo is safe even when app.getAppMetrics missing
  const info = pm.getMemoryUsageInfo();
  assert.equal(info.totalMB, 0);
  assert.deepEqual(info.details, []);
  pm.destroy();
});
