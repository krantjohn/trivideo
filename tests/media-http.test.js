const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

// Minimal electron mock before loading compiled modules
const mockEl = {
  app: {
    getPath: (name) => {
      const d = path.join(os.tmpdir(), `trivideo-mock-userdata-${process.pid}-${name}`);
      fs.mkdirSync(d, { recursive: true });
      return d;
    },
    isPackaged: false,
  },
  BrowserWindow: class {},
  WebContentsView: class {},
  shell: { openExternal() {}, showItemInFolder() {}, openPath: async () => '' },
  session: { fromPartition: () => ({ setPermissionRequestHandler() {} }) },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
};
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: mockEl,
};

const { downloadFile, sanitizeHeadersForTarget, isSafeCookieHost, DownloadCancelledError } = require('../dist/main/media-http');
const { ProcessManager } = require('../dist/main/media-process');

function startServer(handler) {
  return new Promise((resolve) => {
    const srv = http.createServer(handler);
    srv.listen(0, '127.0.0.1', () => resolve({ srv, port: srv.address().port }));
  });
}

test('Media HTTP: mid-stream connection abort rejects promptly instead of hanging forever', async () => {
  const { srv, port } = await startServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '1000000' });
    res.write(Buffer.alloc(16384, 0x11));
    // Destroy socket mid-stream after 80ms
    setTimeout(() => res.socket.destroy(), 80);
  });
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trivideo-mhttp-')), 'broken.mp4');
  try {
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/v.mp4`, dest, { expectedKind: 'video', timeoutMs: 5000 }),
      /中断|提前关闭|aborted|socket/i
    );
    assert.equal(fs.existsSync(dest), false, 'Partial download must not be renamed to final .mp4');
    const leftover = fs.readdirSync(path.dirname(dest));
    assert.equal(leftover.length, 0, 'No .part files left behind on failure');
  } finally {
    srv.closeAllConnections?.();
    srv.close();
  }
});

test('Media HTTP: HTML risk-control response is rejected and never saved as .mp4', async () => {
  const { srv, port } = await startServer((_req, res) => {
    const body = Buffer.from('<!DOCTYPE html><html><body>风控验证</body></html>');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Length': String(body.length) });
    res.end(body);
  });
  const dest = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'trivideo-mhttp-')), 'fake.mp4');
  try {
    await assert.rejects(
      downloadFile(`http://127.0.0.1:${port}/play`, dest, { expectedKind: 'video' }),
      /非媒体内容|HTML/
    );
    assert.equal(fs.existsSync(dest), false);
  } finally {
    srv.close();
  }
});

test('Media HTTP: session Cookie is stripped on cross-domain redirect', async () => {
  const seen = { firstCookie: null, secondCookie: null };
  const { srv: srv2, port: port2 } = await startServer((req, res) => {
    seen.secondCookie = req.headers.cookie || null;
    res.writeHead(200, { 'Content-Type': 'video/mp4' });
    res.end(Buffer.alloc(2048, 0x22));
  });
  const { srv: srv1, port: port1 } = await startServer((req, res) => {
    seen.firstCookie = req.headers.cookie || null;
    res.writeHead(302, { Location: `http://evil.example:${port2}/cdn.mp4` });
    res.end();
  });
  // Redirect target host "evil.example" (mapped via custom lookup not needed: we test sanitizeHeadersForTarget directly too)
  assert.equal(isSafeCookieHost('v26-web.douyinvod.com'), true);
  assert.equal(isSafeCookieHost('evil.example'), false);
  const h1 = sanitizeHeadersForTarget({ Cookie: 'sessionid=secret', 'User-Agent': 'UA' }, new URL('https://v26.douyinvod.com/a'));
  assert.equal(h1.Cookie, 'sessionid=secret');
  const h2 = sanitizeHeadersForTarget({ Cookie: 'sessionid=secret' }, new URL('https://evil.example/a'));
  assert.equal(h2.Cookie, undefined);
  srv1.closeAllConnections?.(); srv1.close();
  srv2.closeAllConnections?.(); srv2.close();
});

test('Media HTTP: AbortSignal cancels an ongoing slow download cleanly', async () => {
  const { srv, port } = await startServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': '5000000' });
    const timer = setInterval(() => {
      try { res.write(Buffer.alloc(4096, 0x33)); } catch {}
    }, 30);
    res.on('close', () => clearInterval(timer));
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'trivideo-mhttp-'));
  const ctrl = new AbortController();
  const p = downloadFile(`http://127.0.0.1:${port}/slow.mp4`, path.join(dir, 'out.mp4'), {
    expectedKind: 'video', signal: ctrl.signal,
  });
  setTimeout(() => ctrl.abort(), 120);
  await assert.rejects(p, (err) => err instanceof DownloadCancelledError || err.code === 'DOWNLOAD_CANCELLED');
  assert.equal(fs.readdirSync(dir).length, 0);
  srv.closeAllConnections?.(); srv.close();
});

test('ProcessManager: cancelTask terminates a long-running child process tree', async () => {
  const pm = new ProcessManager();
  // Spawn node child that sleeps 60s and prints a heartbeat so stdout is open
  const nodeExe = process.execPath;
  const script = 'setInterval(() => console.log("tick"), 500);';
  const promise = pm.run(nodeExe, ['-e', script], { taskId: 'task-x', timeoutMs: 60000 });
  await new Promise((r) => setTimeout(r, 300));
  const cancelled = pm.cancelTask('task-x');
  assert.equal(cancelled, true);
  await assert.rejects(promise);
  assert.equal(pm.cancelTask('task-nonexistent'), false);
});
