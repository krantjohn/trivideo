import { session, Session, net } from 'electron';
import { PlatformId, PlatformSessionStatus } from '../types';
import { PLATFORM_CONFIGS } from './platform-config';

const CHROME_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

// Pure telemetry/extension-probe URLs that waste proxy sockets & main-thread JS without affecting playback or login
const NOISE_BLOCK_URLS = [
  'chrome-extension://*/*',
  '*://mcs.zijieapi.com/*',
  '*://mon.zijieapi.com/*',
  '*://data.bilibili.com/*',
  '*://cm.bilibili.com/*',
];

export class SessionManager {
  private sessions: Map<PlatformId, Session> = new Map();
  private sessionCreatedCallbacks: Array<(platform: PlatformId, ses: Session) => void> = [];
  private noiseFilteredSessions: WeakSet<object> = new WeakSet();

  constructor() {
    // Lazy initialization: sessions are opened on-demand per platform in getSession()
    // so unused persistent Chromium partitions do not slow down startup.
  }

  public onSessionCreated(cb: (platform: PlatformId, ses: Session) => void): void {
    this.sessionCreatedCallbacks.push(cb);
  }

  public getInitializedSessions(): Array<[PlatformId, Session]> {
    return Array.from(this.sessions.entries());
  }

  private createAndConfigureSession(platform: PlatformId): Session {
    const partitionName = `persist:${platform}`;
    const ses = session.fromPartition(partitionName, { cache: true });

    // Apply standard modern Chrome user agent
    ses.setUserAgent(CHROME_USER_AGENT);

    // Handle permissions safely
    ses.setPermissionRequestHandler((_webContents, permission, callback) => {
      const allowedPermissions = ['media', 'mediaKeySystem', 'fullscreen'];
      if (allowedPermissions.includes(permission)) {
        callback(true);
      } else {
        callback(false);
      }
    });

    // Warm TLS/HTTP connections to critical CDN origins in the background (non-blocking)
    this.warmCdnConnections(platform, ses);

    // Filter unwanted popups and downloads
    ses.on('will-download', (_event, item) => {
      console.log(`[${platform}] Download requested: ${item.getFilename()}`);
    });

    // Attach C++-filtered request noise cancellation (only when Electron supports filter+listener)
    this.installNetworkNoiseFilter(ses);

    this.sessions.set(platform, ses);
    for (const cb of this.sessionCreatedCallbacks) {
      try {
        cb(platform, ses);
      } catch {
        // ignore listener errors
      }
    }
    return ses;
  }

  private installNetworkNoiseFilter(ses: Session): void {
    if (!ses || this.noiseFilteredSessions.has(ses as unknown as object)) return;
    const wr = (ses as any).webRequest;
    if (!wr || typeof wr.onBeforeRequest !== 'function' || wr.onBeforeRequest.length < 2) {
      return;
    }
    try {
      this.noiseFilteredSessions.add(ses as unknown as object);
      wr.onBeforeRequest({ urls: NOISE_BLOCK_URLS }, (_details: unknown, callback: (resp: { cancel?: boolean }) => void) => {
        callback({ cancel: true });
      });
    } catch {
      // Ignore if session webRequest cannot attach filter in mock/test environments
    }
  }

  private warmCdnConnections(platform: PlatformId, ses: Session): void {
    const origins: Partial<Record<PlatformId, string[]>> = {
      douyin: ['https://lf-douyin-pc-web.douyinstatic.com', 'https://v26-web.douyinvod.com', 'https://p3-pc-sign.douyinpic.com'],
      bilibili: ['https://i0.hdslb.com', 'https://upos-sz-mirrorcos.bilivideo.com', 'https://s1.hdslb.com'],
    };
    const list = origins[platform] || [];
    for (const origin of list) {
      try {
        // HEAD with small timeout triggers Chromium network pool prewarm (DNS + TCP + TLS)
        const req = net.request({ url: origin + '/favicon.ico', method: 'HEAD', session: ses });
        req.on('response', (res) => { res.on('data', () => {}); });
        req.on('error', () => {});
        req.end();
      } catch {}
    }
  }

  public getSession(platform: PlatformId): Session {
    let ses = this.sessions.get(platform);
    if (!ses) {
      ses = this.createAndConfigureSession(platform);
    }
    return ses;
  }

  public async getSessionStatus(platform: PlatformId): Promise<PlatformSessionStatus> {
    const ses = this.getSession(platform);
    try {
      const cookies = await ses.cookies.get({});
      let isLoggedIn = false;
      let accountName: string | undefined;

      if (platform === 'bilibili') {
        const sessdata = cookies.find((c) => c.name === 'SESSDATA');
        const dedeId = cookies.find((c) => c.name === 'DedeUserID');
        isLoggedIn = Boolean(sessdata && sessdata.value);
        if (dedeId && dedeId.value) {
          accountName = `UID: ${dedeId.value}`;
        }
      } else if (platform === 'douyin') {
        const sessionid = cookies.find((c) => c.name === 'sessionid' || c.name === 'sessionid_ss');
        const uid = cookies.find((c) => c.name === 'passport_auth_status' || c.name === 'passport_auth_status_ss');
        const sidTt = cookies.find((c) => c.name === 'sid_tt' || c.name === 'uid_tt');
        isLoggedIn = Boolean((sessionid && sessionid.value) || (sidTt && sidTt.value));
        if (uid && uid.value) {
          accountName = '已登录用户';
        }
      } else if (platform === 'xiaohongshu') {
        const webSession = cookies.find((c) => c.name === 'web_session' || c.name === 'web_session_ss');
        const userId = cookies.find((c) => c.name === 'customer_client_id');
        isLoggedIn = Boolean(webSession && webSession.value);
        if (userId) {
          accountName = '小红书会员';
        }
      } else if (platform === 'youtube') {
        const loginCookie = cookies.find(
          (c) => c.name === 'LOGIN_INFO' || c.name === 'SAPISID' || c.name === '__Secure-3PSID' || c.name === 'SID'
        );
        isLoggedIn = Boolean(loginCookie && loginCookie.value);
        if (isLoggedIn) {
          accountName = 'YouTube用户';
        }
      } else if (platform === 'kuaishou') {
        const webSt = cookies.find((c) => c.name === 'kuaishou.server.web_st' || c.name === 'passToken');
        const userId = cookies.find((c) => c.name === 'userId');
        isLoggedIn = Boolean(webSt && webSt.value);
        if (userId && userId.value) {
          accountName = `快手用户: ${userId.value}`;
        } else if (isLoggedIn) {
          accountName = '快手会员';
        }
      }

      return {
        platform,
        isLoggedIn,
        cookieCount: cookies.length,
        lastChecked: Date.now(),
        accountName,
      };
    } catch (err) {
      console.error(`[SessionManager] Failed to get cookies for ${platform}:`, err);
      return {
        platform,
        isLoggedIn: false,
        cookieCount: 0,
        lastChecked: Date.now(),
      };
    }
  }

  public async getAllSessionStatuses(): Promise<Record<PlatformId, PlatformSessionStatus>> {
    const platforms = Object.keys(PLATFORM_CONFIGS) as PlatformId[];
    const results = await Promise.all(platforms.map((p) => this.getSessionStatus(p)));
    const statuses = {} as Record<PlatformId, PlatformSessionStatus>;
    platforms.forEach((p, idx) => {
      statuses[p] = results[idx];
    });
    return statuses;
  }

  public async clearSession(platform: PlatformId): Promise<void> {
    const ses = this.getSession(platform);
    try {
      await ses.clearStorageData({
        storages: ['cookies', 'localstorage', 'indexdb', 'websql', 'serviceworkers', 'cachestorage'],
      });
      console.log(`[SessionManager] Cleared session storage for ${platform}`);
    } catch (err) {
      console.error(`[SessionManager] Failed to clear session for ${platform}:`, err);
    }
  }

  public async clearAllCache(): Promise<void> {
    const platforms = Object.keys(PLATFORM_CONFIGS) as PlatformId[];
    for (const platform of platforms) {
      try {
        const ses = this.getSession(platform);
        await ses.clearCache();
        console.log(`[SessionManager] Cleared cache for ${platform}`);
      } catch (err) {
        console.error(`[SessionManager] Failed to clear cache for ${platform}:`, err);
      }
    }
  }
}
