const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

// Compile first or require from compiled dist/main
const { compareVersions } = require('../dist/main/updater');
const { PlatformManager } = require('../dist/main/platform-manager');

test('Adaptive Zoom: Bilibili scaling calculation for split screens', () => {
  // At >= 1160px, zoom should be 1.0 (no scaling needed)
  assert.equal(PlatformManager.calculateAdaptiveZoomFactor('bilibili', 1200), 1.0);
  assert.equal(PlatformManager.calculateAdaptiveZoomFactor('bilibili', 1160), 1.0);

  // In split-screen mode (~580px pane width), zoom should scale proportionally to 0.5
  const factor580 = PlatformManager.calculateAdaptiveZoomFactor('bilibili', 580);
  assert.equal(factor580, 0.5);

  // In typical dual split pane (~550px pane width)
  const factor550 = PlatformManager.calculateAdaptiveZoomFactor('bilibili', 550);
  assert.ok(factor550 >= 0.47 && factor550 <= 0.48);

  // In wider split mode (~700px pane width)
  const factor700 = PlatformManager.calculateAdaptiveZoomFactor('bilibili', 700);
  assert.ok(factor700 >= 0.60 && factor700 <= 0.61);

  // Clamped to minimum 0.25
  const factor200 = PlatformManager.calculateAdaptiveZoomFactor('bilibili', 200);
  assert.equal(factor200, 0.25);

  // Other platforms remain 1.0
  assert.equal(PlatformManager.calculateAdaptiveZoomFactor('youtube', 500), 1.0);
  assert.equal(PlatformManager.calculateAdaptiveZoomFactor('douyin', 500), 1.0);
  assert.equal(PlatformManager.calculateAdaptiveZoomFactor('xiaohongshu', 500), 1.0);
});

test('App Updater: Semantic version comparison', () => {
  assert.equal(compareVersions('1.0.3', '1.0.2'), 1);
  assert.equal(compareVersions('1.0.2', '1.0.3'), -1);
  assert.equal(compareVersions('1.0.2', '1.0.1'), 1);
  assert.equal(compareVersions('1.0.1', '1.0.2'), -1);
  assert.equal(compareVersions('1.0.2', '1.0.2'), 0);
  assert.equal(compareVersions('v1.0.2', '1.0.1'), 1);
  assert.equal(compareVersions('1.0.2', 'v1.0.2'), 0);
  assert.equal(compareVersions('1.0.10', '1.0.9'), 1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('1.1.0', '1.0.9'), 1);
  // Edge cases
  assert.equal(compareVersions('', ''), 0);
  assert.equal(compareVersions('1.0.0.1', '1.0.0'), 1);
  assert.equal(compareVersions('1.0.0', '1.0.0.1'), -1);
  assert.equal(compareVersions('v2', 'v1.9.9'), 1);
});

test('UI String Cleanup: Removal of redundant text and deprecated tabs', () => {
  const topNavCode = fs.readFileSync(path.join(__dirname, '../src/renderer/components/TopNav.tsx'), 'utf-8');
  const sidebarCode = fs.readFileSync(path.join(__dirname, '../src/renderer/components/Sidebar.tsx'), 'utf-8');
  const categoryBarCode = fs.readFileSync(path.join(__dirname, '../src/renderer/components/CategoryBar.tsx'), 'utf-8');
  const appCode = fs.readFileSync(path.join(__dirname, '../src/renderer/App.tsx'), 'utf-8');

  // 1. Search box placeholder and title simplified from '全平台统一搜索' to '搜索'
  assert.ok(!topNavCode.includes('全平台统一搜索'), 'TopNav must not contain "全平台统一搜索"');
  assert.ok(topNavCode.includes('搜索 (Enter)...'), 'TopNav must use concise search placeholder');

  // 2. Redundant "已登录" badge removed from TopNav and Sidebar
  assert.ok(!topNavCode.includes('已登录'), 'TopNav tabs must not contain redundant "已登录" badge');
  assert.ok(!sidebarCode.includes('已登录 · 独立会话保护'), 'Sidebar must not contain "已登录 · 独立会话保护" status pill');

  // 3. Browsing history and deprecated CategoryBar/VideoGrid switches stay removed;
  //    Enhanced Favorites + Download History (user-requested v2 features) are present via dedicated UI.
  assert.ok(!sidebarCode.includes('播放历史'), 'Sidebar must not contain "播放历史" button');
  assert.ok(!topNavCode.includes('收藏当前页面'), 'TopNav must not use legacy bookmark button label');
  assert.ok(!categoryBarCode.includes('原网浏览'), 'CategoryBar must not contain mode switcher for original browse');
  assert.ok(!appCode.includes('<HistoryView'), 'App.tsx must not render legacy HistoryView');

  // 4. Enhanced FavoritesView, DownloadHistoryPanel, and Bookmark button exist and are mounted
  assert.ok(fs.existsSync(path.join(__dirname, '../src/renderer/components/FavoritesView.tsx')), 'Enhanced FavoritesView.tsx must exist');
  assert.ok(fs.existsSync(path.join(__dirname, '../src/renderer/components/DownloadHistoryPanel.tsx')), 'DownloadHistoryPanel.tsx must exist');
  assert.ok(appCode.includes('<FavoritesView'), 'App.tsx mounts enhanced FavoritesView');
  assert.ok(topNavCode.includes('btn-bookmark-current'), 'TopNav has one-click bookmark button');
  assert.ok(!fs.existsSync(path.join(__dirname, '../src/renderer/components/VideoGrid.tsx')), 'Legacy VideoGrid.tsx stays deleted');
});

test('NSIS Overwrite Upgrade Configuration: electron-builder.yml and installer.nsh validation', () => {
  const builderContent = fs.readFileSync(path.join(__dirname, '../electron-builder.yml'), 'utf-8');
  const nshContent = fs.readFileSync(path.join(__dirname, '../build/installer.nsh'), 'utf-8');

  // Overwrite upgrade persistence guarantees matching v1.0.1 standard GUID
  assert.ok(builderContent.includes('guid: 9a0860ac-5b35-56d3-9062-a2697b0588fb'), 'NSIS must have standard v1.0.1 GUID for overwrite recognition');
  assert.ok(builderContent.includes('uninstallDisplayName: ${productName}'), 'NSIS must have unified uninstallDisplayName');
  assert.ok(builderContent.includes('deleteAppDataOnUninstall: false'), 'Must protect user data on upgrades/uninstalls');
  assert.ok(builderContent.includes('allowToChangeInstallationDirectory: true'), 'Must support directory selection');
  assert.ok(builderContent.includes('oneClick: false'), 'Standard installation wizard');
  assert.ok(builderContent.includes('artifactName: TriVideo-Setup-${version}.${ext}'), 'Must use ASCII-safe installer artifact name');
  assert.ok(builderContent.includes('artifactName: TriVideo-Portable-${version}.${ext}'), 'Must use ASCII-safe portable artifact name');

  // installer.nsh checks both standard GUID and legacy keys
  assert.ok(nshContent.includes('9a0860ac-5b35-56d3-9062-a2697b0588fb'), 'installer.nsh must check 9a0860ac GUID');
  assert.ok(nshContent.includes('e89f81a6-8025-4c07-b31a-e7c65349b1fa'), 'installer.nsh must clean legacy GUID');
});
