const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const EventEmitter = require('node:events');

function getTempStoragePath(prefix = 'trivideo-startup-opt') {
  const tmpDir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(tmpDir, { recursive: true });
  return path.join(tmpDir, 'storage.json');
}

class MockWebContents extends EventEmitter {
  constructor() {
    super();
    this.audioMuted = false;
    this.loadedUrls = [];
    this.destroyed = false;
  }
  setAudioMuted(val) { this.audioMuted = val; }
  isAudioMuted() { return this.audioMuted; }
  send(channel, ...args) { this.emit(channel, ...args); }
  executeJavaScript() { return Promise.resolve(); }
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
  goBack() {}
  goForward() {}
  reload() {}
  stop() {}
}

class MockWebContentsView {
  constructor(opts) {
    this.opts = opts;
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

const createdPartitions = [];
const mockElectron = {
  app: {
    getPath: () => os.tmpdir(),
    isPackaged: false,
  },
  BrowserWindow: MockBrowserWindow,
  WebContentsView: MockWebContentsView,
  shell: { openExternal() {} },
  session: {
    fromPartition(name) {
      createdPartitions.push(name);
      return {
        setUserAgent() {},
        setPermissionRequestHandler() {},
        on() {},
        cookies: { get: async () => [] },
        webRequest: { onResponseStarted() {} },
        clearCache: async () => {},
        clearStorageData: async () => {},
      };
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
const { MediaDownloader } = require('../dist/main/media-downloader');

test('Startup Optimization: SessionManager initializes partitions lazily on demand', () => {
  createdPartitions.length = 0;
  const sm = new SessionManager();

  assert.equal(createdPartitions.length, 0, 'Constructor must not open any persistent partition on startup');
  assert.equal(sm.getInitializedSessions().length, 0);

  let createdHookCalled = null;
  sm.onSessionCreated((p) => {
    createdHookCalled = p;
  });

  const dySes = sm.getSession('douyin');
  assert.ok(dySes);
  assert.equal(createdHookCalled, 'douyin');
  assert.deepEqual(createdPartitions, ['persist:douyin'], 'Only requested partition should be opened');

  // Calling again hits cache without recreating
  const dySes2 = sm.getSession('douyin');
  assert.equal(dySes2, dySes);
  assert.equal(createdPartitions.length, 1);
});

test('Startup Optimization: PlatformManager creates and loads only the active platform at startup', () => {
  createdPartitions.length = 0;
  const storagePath = getTempStoragePath();
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });

  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });

  // Only active platform view should be created; 0 URLs loaded before loadInitialViews()
  assert.equal(pm.platformViews.size, 1, 'Only active platform view should exist before switching');
  assert.equal(createdPartitions.length, 1, 'Only active partition should be opened');
  assert.equal(createdPartitions[0], 'persist:douyin');

  const dyView = pm.platformViews.getRaw('douyin');
  assert.ok(dyView);
  assert.equal(dyView.webContents.loadedUrls.length, 0, 'deferInitialLoad must defer loadURL until loadInitialViews()');

  // Trigger deferred initial load
  pm.loadInitialViews();
  assert.equal(dyView.webContents.loadedUrls.length, 1);
  assert.equal(dyView.webContents.loadedUrls[0], 'https://www.douyin.com/?recommend=1');
  assert.equal(pm.platformViews.size, 1, 'Inactive platforms must still remain unloaded');

  // Switching to bilibili lazily creates and loads bilibili on demand
  pm.switchPlatform('bilibili');
  assert.equal(pm.platformViews.size, 2);
  const biliView = pm.platformViews.getRaw('bilibili');
  assert.equal(biliView.webContents.loadedUrls.length, 1);
  assert.equal(biliView.webContents.loadedUrls[0], 'https://www.bilibili.com/');
});

test('Startup Optimization: searchAllPlatforms then switching platform preserves search results without overwriting with homeUrl', async () => {
  const storagePath = getTempStoragePath();
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });

  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  // Kuaishou was never loaded yet; searchAllPlatforms must load search URL directly without homeUrl
  await pm.searchAllPlatforms('猫咪');
  const ksView = pm.platformViews.getRaw('kuaishou');
  assert.ok(ksView);
  assert.equal(ksView.webContents.loadedUrls.length, 1);
  assert.match(ksView.webContents.loadedUrls[0], /searchKey=/);

  // Switching to kuaishou afterwards must NOT overwrite the search page with homeUrl
  pm.switchPlatform('kuaishou');
  assert.equal(ksView.webContents.loadedUrls.length, 1);
});

test('Startup Optimization: MediaDownloader hooks lazy sessions on creation without forcing all 5 partitions open', () => {
  createdPartitions.length = 0;
  const storagePath = getTempStoragePath();
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
  });

  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });

  const attached = [];
  const origFromPartition = mockElectron.session.fromPartition;
  mockElectron.session.fromPartition = (name) => {
    const s = origFromPartition(name);
    s.webRequest = {
      onResponseStarted() {
        attached.push(name);
      },
    };
    return s;
  };

  // Recreate with instrumented fromPartition
  createdPartitions.length = 0;
  const sm2 = new SessionManager();
  const pm2 = new PlatformManager(win, sm2, storage, { deferInitialLoad: true });
  const dl = new MediaDownloader(win, pm2, sm2, {
    binDir: path.join(os.tmpdir(), 'bin-test'),
    downloadDir: path.join(os.tmpdir(), 'dl-test'),
  });
  assert.ok(dl);
  assert.deepEqual(attached, ['persist:douyin'], 'Only active session sniffer should be attached initially');

  // When user switches to kuaishou later, sniffer attaches automatically via onSessionCreated
  pm2.switchPlatform('kuaishou');
  assert.deepEqual(attached, ['persist:douyin', 'persist:kuaishou']);

  mockElectron.session.fromPartition = origFromPartition;
});

test('Startup Optimization: StorageManager debounces addHistory, flushes synchronously via flushSync(), and strips inactive huge customBgImage from bootstrap', async () => {
  const storagePath = getTempStoragePath();
  const storage = new StorageManager(storagePath);
  const largeBase64 = 'data:image/jpeg;base64,' + 'A'.repeat(2048);

  storage.updateSettings({
    platformSetupCompleted: true,
    customBgEnabled: false,
    customBgImage: largeBase64,
  });

  // Bootstrap settings omits inactive huge base64 while full getSettings preserves it
  const bootSettings = storage.getBootstrapSettings();
  assert.equal(bootSettings.customBgImage, '', 'Inactive large customBgImage must be omitted from startup bootstrap');
  assert.equal(storage.getSettings().customBgImage, largeBase64, 'Full getSettings must preserve customBgImage');

  // addHistory schedules async save and flushSync persists immediately
  storage.addHistory('douyin', '测试视频', 'https://www.douyin.com/video/123');
  storage.flushSync();

  const reloaded = new StorageManager(storagePath);
  assert.equal(reloaded.getHistory().length, 1);
  assert.equal(reloaded.getHistory()[0].title, '测试视频');
});

test('Startup Optimization: switchPlatform with skipHomeLoad skips homeUrl in updateViewPlacement before navigate', () => {
  const storagePath = getTempStoragePath('trivideo-skip-home');
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });

  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  // Switch to bilibili with skipHomeLoad: true (as openLoginModal does before navigate(loginUrl))
  pm.switchPlatform('bilibili', { skipHomeLoad: true });
  const biliView = pm.platformViews.getRaw('bilibili');
  assert.ok(biliView);
  assert.equal(biliView.webContents.loadedUrls.length, 0, 'skipHomeLoad must not trigger homeUrl load inside updateViewPlacement');

  pm.navigate('https://passport.bilibili.com/login');
  assert.deepEqual(biliView.webContents.loadedUrls, ['https://passport.bilibili.com/login']);
});

test('Runtime Lag Optimization: searchActivePlatforms searches only visible pane(s) without waking inactive platforms', async () => {
  const storagePath = getTempStoragePath('trivideo-active-search');
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou', 'youtube'],
  });

  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });
  pm.loadInitialViews();

  const res = await pm.searchActivePlatforms('猫猫');
  assert.deepEqual(res.submittedPlatforms, ['douyin'], 'Single mode searchActivePlatforms must target only active platform');
  assert.equal(pm.platformViews.getRaw('bilibili'), undefined, 'Inactive bilibili must not be woken');
  assert.equal(pm.platformViews.getRaw('youtube'), undefined, 'Inactive youtube must not be woken');

  // Switch to split mode -> searches only visible split panes
  pm.setLayoutMode('split');
  const splitRes = await pm.searchActivePlatforms('风景');
  const visible = pm.getVisiblePanes().map((p) => p.platform);
  assert.deepEqual(splitRes.submittedPlatforms, visible);
});

test('Runtime Lag Optimization: releaseBackgroundViews destroys hidden views while preserving active view', () => {
  const storagePath = getTempStoragePath('trivideo-release-bg');
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'douyin',
    enabledPlatformIds: ['bilibili', 'douyin', 'kuaishou'],
  });

  const win = new MockBrowserWindow();
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });
  pm.loadInitialViews();
  pm.switchPlatform('bilibili');
  pm.switchPlatform('kuaishou');
  pm.switchPlatform('douyin');

  // Active is douyin; bilibili and kuaishou are hidden background views
  const res = pm.releaseBackgroundViews();
  assert.equal(res.releasedCount, 2);
  assert.ok(pm.platformViews.getRaw('douyin'), 'Active douyin view must be preserved');
  assert.equal(pm.platformViews.getRaw('bilibili'), undefined);
  assert.equal(pm.platformViews.getRaw('kuaishou'), undefined);
});

test('Runtime Lag Optimization: updateSettingsDeferred defers sync write until flushSync() and Bilibili CSS injects once per doc', () => {
  const storagePath = getTempStoragePath('trivideo-deferred-settings');
  const storage = new StorageManager(storagePath);
  storage.updateSettings({
    platformSetupCompleted: true,
    lastPlatform: 'bilibili',
    enabledPlatformIds: ['bilibili', 'douyin'],
  });

  storage.updateSettingsDeferred({ lastPlatform: 'douyin' });
  // Not immediately flushed until timer or flushSync()
  assert.equal(storage.getSettings().lastPlatform, 'douyin');
  storage.flushSync();
  const reloaded = new StorageManager(storagePath);
  assert.equal(reloaded.getSettings().lastPlatform, 'douyin');

  // Bilibili CSS injection deduplicates repeated did-finish-load / did-navigate-in-page on the same doc
  const win = new MockBrowserWindow();
  let insertCount = 0;
  let execCount = 0;
  const sm = new SessionManager();
  const pm = new PlatformManager(win, sm, storage, { deferInitialLoad: true });
  storage.updateSettings({ lastPlatform: 'bilibili' });
  const biliView = pm.ensureView('bilibili', false);
  biliView.webContents.insertCSS = () => {
    insertCount++;
    return Promise.resolve();
  };
  biliView.webContents.executeJavaScript = () => {
    execCount++;
    return Promise.resolve();
  };
  biliView.webContents.getURL = () => 'https://www.bilibili.com/video/BV1test';

  biliView.webContents.emit('dom-ready');
  biliView.webContents.emit('did-finish-load');
  biliView.webContents.emit('did-navigate-in-page');
  assert.equal(insertCount, 1, 'Bilibili CSS should inject once per document navigation');
});
