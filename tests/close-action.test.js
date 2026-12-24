const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const EventEmitter = require('node:events');

// Mock electron for window-lifecycle tests
const state = { trayCreated: false, trayDestroyed: false, menuItems: null, dialogResponses: [], dialogCalls: [], appQuitCalls: 0, nextDialogScenarios: [] };
const mockIpcMain = new EventEmitter();
const mockElectron = {
  app: {
    on: () => {},
    quit: () => { state.appQuitCalls++; },
    getPath: () => path.join(require('os').tmpdir(), 'th-test-userdata'),
  },
  ipcMain: mockIpcMain,
  BrowserWindow: class MockDlgWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.destroyed = false;
      this.webContents = { setWindowOpenHandler() {} };
      setTimeout(() => this.emit('ready-to-show'), 5);
    }
    show() {}
    focus() {}
    isDestroyed() { return this.destroyed; }
    close() { if (this.destroyed) return; this.destroyed = true; this.emit('closed'); }
    loadFile() {
      setTimeout(() => {
        if (this.destroyed) return;
        const scenario = state.nextDialogScenarios.shift() || { action: 'cancel', remember: false };
        mockIpcMain.emit('closeDialog:respond', { sender: this.webContents }, scenario.action, scenario.remember);
      }, 15);
      return Promise.resolve();
    }
  },
  Tray: class {
    constructor(img) { state.trayCreated = true; this.destroyed = false; }
    setToolTip() {}
    setContextMenu(m) { state.menuItems = m.items.map(i => i.label || i.type); }
    on() {}
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; state.trayDestroyed = true; }
  },
  Menu: {
    buildFromTemplate: (tpl) => ({ items: tpl }),
  },
  nativeImage: {
    createFromPath: () => ({ isEmpty: () => false, resize: () => ({}) }),
  },
  dialog: {
    showMessageBox: async (win, opts) => {
      state.dialogCalls.push({ buttons: opts.buttons, checkboxLabel: opts.checkboxLabel });
      const next = state.dialogResponses.shift() || { response: 2, checkboxChecked: false };
      return next;
    },
  },
};
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: mockElectron,
};

const { resolveCloseBehavior, attachCloseToTrayBehavior } = require('../dist/main/window-lifecycle');

class FakeMainWindow extends EventEmitter {
  constructor() {
    super();
    this.hidden = false;
    this.shown = true;
    this.destroyed = false;
  }
  isDestroyed() { return this.destroyed; }
  getContentBounds() { return { x: 0, y: 0, width: 1200, height: 800 }; }
  isMinimized() { return false; }
  restore() {}
  show() { this.shown = true; this.hidden = false; }
  focus() {}
  hide() { this.hidden = true; this.shown = false; }
  fireClose() {
    let prevented = false;
    this.emit('close', { preventDefault: () => { prevented = true; } });
    return prevented;
  }
}

function fakeStorage(initial = {}) {
  const settings = { closeAction: 'ask', muteOnBackground: false, ...initial };
  return {
    getSettings: () => ({ ...settings }),
    updateSettings: (partial) => { Object.assign(settings, partial); return { ...settings }; },
  };
}

const flush = () => new Promise(r => setTimeout(r, 20));

test('resolveCloseBehavior: maps closeAction and explicit quit correctly', () => {
  assert.equal(resolveCloseBehavior('exit', false), 'quit');
  assert.equal(resolveCloseBehavior('tray', false), 'minimize-to-tray');
  assert.equal(resolveCloseBehavior('ask', false), 'prompt');
  assert.equal(resolveCloseBehavior(undefined, false), 'prompt');
  assert.equal(resolveCloseBehavior('tray', true), 'quit', 'Explicit quit must bypass tray');
});

test('Close to tray mode: close event hides window to tray without quitting, tray menu restores & exits', async () => {
  const win = new FakeMainWindow();
  const storage = fakeStorage({ closeAction: 'tray' });
  let quitRequested = 0;
  const ctrl = attachCloseToTrayBehavior({ mainWindow: win, storageManager: storage, onQuitRequested: () => { quitRequested++; } });

  const prevented = win.fireClose();
  assert.equal(prevented, true, 'Close event prevented in tray mode');
  assert.equal(win.hidden, true, 'Window hidden into tray');
  assert.equal(quitRequested, 0, 'App did not quit');
  assert.equal(state.trayCreated, true, 'Tray icon created');
  assert.ok(state.menuItems.includes('显示同画窗口') && state.menuItems.includes('退出程序'));

  // Restore via ctrl.restoreWindow()
  ctrl.restoreWindow();
  assert.equal(win.hidden, false, 'Window restored from tray');
  assert.equal(state.trayDestroyed, true, 'Tray icon removed on restore');

  // Explicit requestQuit triggers real quit
  ctrl.requestQuit();
  assert.equal(quitRequested, 1);
  assert.equal(win.fireClose(), false, 'After explicit quit, close proceeds unblocked');
  ctrl.dispose();
});

test('First close with closeAction=ask: shows themed dialog; remembers choice if checked', async () => {
  state.nextDialogScenarios.push({ action: 'tray', remember: true });
  const win1 = new FakeMainWindow();
  const st1 = fakeStorage({ closeAction: 'ask' });
  attachCloseToTrayBehavior({ mainWindow: win1, storageManager: st1, onQuitRequested: () => {} });
  assert.equal(win1.fireClose(), true);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(st1.getSettings().closeAction, 'tray');
  assert.equal(win1.hidden, true);

  state.nextDialogScenarios.push({ action: 'exit', remember: false });
  const win2 = new FakeMainWindow();
  const st2 = fakeStorage({ closeAction: 'ask' });
  let q2 = 0;
  attachCloseToTrayBehavior({ mainWindow: win2, storageManager: st2, onQuitRequested: () => { q2++; } });
  win2.fireClose();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(q2, 1);
  assert.equal(st2.getSettings().closeAction, 'ask');

  state.nextDialogScenarios.push({ action: 'cancel', remember: false });
  const win3 = new FakeMainWindow();
  const st3 = fakeStorage({ closeAction: 'ask' });
  let q3 = 0;
  attachCloseToTrayBehavior({ mainWindow: win3, storageManager: st3, onQuitRequested: () => { q3++; } });
  win3.fireClose();
  await new Promise(r => setTimeout(r, 80));
  assert.equal(q3, 0);
  assert.equal(win3.hidden, false);
});

test('Close directly when closeAction=exit: closes without prompting', () => {
  state.dialogCalls.length = 0;
  const win = new FakeMainWindow();
  const st = fakeStorage({ closeAction: 'exit' });
  attachCloseToTrayBehavior({ mainWindow: win, storageManager: st, onQuitRequested: () => {} });
  assert.equal(win.fireClose(), false, 'Window close proceeds normally');
  assert.equal(state.dialogCalls.length, 0, 'No prompt shown in exit mode');
});
