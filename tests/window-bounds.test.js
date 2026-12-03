const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const EventEmitter = require('node:events');

function getTempStoragePath(prefix = 'trivideo-winbounds') {
  const dir = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`);
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'storage.json');
}

class MockBrowserWindow extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.opts = opts;
    this._bounds = {
      x: opts.x ?? 100,
      y: opts.y ?? 100,
      width: opts.width ?? 1440,
      height: opts.height ?? 900,
    };
    this._normalBounds = { ...this._bounds };
    this._isMaximized = false;
    this._isMinimized = false;
    this._isFullScreen = false;
    this._destroyed = false;
    this._shown = false;
    this.webContents = new EventEmitter();
  }
  getBounds() { return { ...this._bounds }; }
  setBounds(b) { this._bounds = { ...this._bounds, ...b }; }
  getNormalBounds() { return { ...this._normalBounds }; }
  isMaximized() { return this._isMaximized; }
  maximize() {
    this._normalBounds = { ...this._bounds };
    this._isMaximized = true;
    this._bounds = { x: 0, y: 0, width: 2560, height: 1400 };
    this.emit('maximize');
  }
  unmaximize() {
    this._isMaximized = false;
    this._bounds = { ...this._normalBounds };
    this.emit('unmaximize');
  }
  isMinimized() { return this._isMinimized; }
  isFullScreen() { return this._isFullScreen; }
  isDestroyed() { return this._destroyed; }
  show() { this._shown = true; }
  loadFile() { return Promise.resolve(); }
  loadURL() { return Promise.resolve(); }
}

const mockDisplays = [
  { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
];

const mockElectron = {
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  BrowserWindow: MockBrowserWindow,
  screen: { getAllDisplays: () => mockDisplays },
};

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: mockElectron,
};

const { StorageManager } = require('../dist/main/storage');
const {
  resolveInitialWindowBounds,
  attachWindowBoundsPersistence,
  createMainWindow,
} = require('../dist/main/window');

test('WindowBounds: resolveInitialWindowBounds restores valid saved bounds and clamps oversized/offscreen windows', () => {
  const displays = [
    { workArea: { x: 0, y: 0, width: 1920, height: 1040 } },
    { workArea: { x: 1920, y: 0, width: 1920, height: 1040 } },
  ];

  // 1. Default when empty
  assert.deepEqual(resolveInitialWindowBounds(undefined, displays), {
    width: 1440,
    height: 900,
    isMaximized: false,
  });

  // 2. Valid saved bounds on secondary monitor preserved
  assert.deepEqual(
    resolveInitialWindowBounds({ width: 1600, height: 920, x: 2050, y: 60, isMaximized: true }, displays),
    { width: 1600, height: 920, x: 2050, y: 60, isMaximized: true }
  );

  // 3. Disconnected external monitor coordinates discarded & clamped to primary display
  const fallback = resolveInitialWindowBounds(
    { width: 2400, height: 1300, x: 3800, y: 200, isMaximized: false },
    [displays[0]]
  );
  assert.equal(fallback.width, 1920);
  assert.equal(fallback.height, 1040);
  assert.equal(fallback.x, undefined);
  assert.equal(fallback.y, undefined);

  // 4. Below minimum size clamped up to 1024x650
  const minClamped = resolveInitialWindowBounds({ width: 600, height: 400 }, displays);
  assert.equal(minClamped.width, 1024);
  assert.equal(minClamped.height, 650);
});

test('WindowBounds: StorageManager sanitizes and persists windowBounds & rememberWindowSize', () => {
  const storagePath = getTempStoragePath();
  const storage = new StorageManager(storagePath);
  assert.equal(storage.getSettings().rememberWindowSize, true);

  storage.updateSettings({
    windowBounds: { width: 1580, height: 960, x: 120, y: 40, isMaximized: false },
  });

  const reloaded = new StorageManager(storagePath);
  assert.deepEqual(reloaded.getSettings().windowBounds, {
    width: 1580,
    height: 960,
    x: 120,
    y: 40,
    isMaximized: false,
  });
});

test('WindowBounds: attachWindowBoundsPersistence preserves normal bounds across maximize, minimize, HTML5 fullscreen, and close', () => {
  const storagePath = getTempStoragePath('trivideo-winbounds-track');
  const storage = new StorageManager(storagePath);
  let htmlFullscreen = false;
  let wasMaxBeforeFs = false;

  const win = new MockBrowserWindow({ width: 1500, height: 920, x: 140, y: 50 });
  const detach = attachWindowBoundsPersistence(win, storage, {
    isHtmlFullscreen: () => htmlFullscreen,
    getWasMaximizedBeforeFullscreen: () => wasMaxBeforeFs,
  });

  // 1. User resizes window normally
  win.setBounds({ width: 1640, height: 980, x: 120, y: 45 });
  win.emit('resize');
  assert.equal(storage.getSettings().windowBounds.width, 1640);
  assert.equal(storage.getSettings().windowBounds.height, 980);
  assert.equal(storage.getSettings().windowBounds.isMaximized, false);

  // 2. User maximizes -> maximized dimensions (2560x1400) must NOT overwrite saved normal width/height
  win.maximize();
  assert.equal(storage.getSettings().windowBounds.isMaximized, true);
  assert.equal(storage.getSettings().windowBounds.width, 1640);
  assert.equal(storage.getSettings().windowBounds.height, 980);

  // 3. Minimized window must NOT save corrupted minimized coords (-32000,-32000)
  win._isMinimized = true;
  win._bounds = { x: -32000, y: -32000, width: 160, height: 28 };
  win.emit('resize');
  assert.equal(storage.getSettings().windowBounds.width, 1640);
  assert.equal(storage.getSettings().windowBounds.x, 120);
  win._isMinimized = false;

  // 4. HTML5 video fullscreen while unmaximized must keep isMaximized=false and normal bounds
  win.unmaximize();
  wasMaxBeforeFs = false;
  htmlFullscreen = true;
  win._bounds = { x: 0, y: 0, width: 2560, height: 1440 };
  win.emit('resize');
  assert.equal(storage.getSettings().windowBounds.width, 1640);
  assert.equal(storage.getSettings().windowBounds.isMaximized, false);

  // 5. Closing flushes synchronously to disk
  htmlFullscreen = false;
  win._bounds = { x: 180, y: 70, width: 1320, height: 820 };
  win.emit('close');
  const reloaded = new StorageManager(storagePath);
  assert.deepEqual(reloaded.getSettings().windowBounds, {
    width: 1320,
    height: 820,
    x: 180,
    y: 70,
    isMaximized: false,
  });
  detach();
});

test('WindowBounds: createMainWindow applies saved bounds and maximizes on ready-to-show when isMaximized is true', () => {
  const win = createMainWindow({
    autoLoad: false,
    rememberWindowSize: true,
    windowBounds: { width: 1600, height: 940, x: 100, y: 40, isMaximized: true },
  });
  assert.equal(win.opts.width, 1600);
  assert.equal(win.opts.height, 940);
  assert.equal(win.opts.x, 100);
  assert.equal(win.opts.y, 40);
  win.emit('ready-to-show');
  assert.equal(win._shown, true);
  assert.equal(win.isMaximized(), true);
});
