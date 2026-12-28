// 풀고 PC 앱 (Windows, Electron)
//
// 서버의 웹앱(https://pulgo.begentgroup.com)을 창에 띄우고 PC 앱 기능을 더한다.
//   - 트레이 상주: 창을 닫아도 친구 메시지·질문 답·통화를 계속 받는다 (알림)
//   - 안 읽은 메시지 수를 작업 표시줄 배지로
//   - 카메라·마이크·화면 공유 (화면/창 고르기)
//   - 외부 링크(claude.ai 등)는 기본 브라우저로
//
// 다른 서버로 접속:  npm start -- --server=http://localhost:3000   (또는 환경변수 PULGO_SERVER)
'use strict';

const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, shell, session, desktopCapturer, Notification, dialog } = require('electron');
const path = require('node:path');

const SERVER = (process.argv.find((a) => a.startsWith('--server='))?.slice(9) || process.env.PULGO_SERVER || 'https://pulgo.begentgroup.com').replace(/\/+$/, '');
const ORIGIN = new URL(SERVER).origin;
const APP_ID = 'com.begent.pulgo.desktop';
const ICON = path.join(__dirname, 'assets', 'icon.png');
const ALLOWED_PERMISSIONS = new Set(['media', 'notifications', 'display-capture', 'clipboard-sanitized-write', 'clipboard-read', 'fullscreen']);

let win = null;
let tray = null;
let quitting = false;
let trayNoticeShown = false;

app.setAppUserModelId(APP_ID);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    const link = argv.find((a) => a.startsWith(`${ORIGIN}/r/`) || a.startsWith(`${ORIGIN}/w/`));
    if (link && win) win.webContents.executeJavaScript(`window.pulgoOpen && window.pulgoOpen(${JSON.stringify(new URL(link).pathname)})`).catch(() => {});
    showWindow();
  });
  app.whenReady().then(() => {
    setupSession();
    createWindow();
    createTray();
    Menu.setApplicationMenu(null);
    setTimeout(checkStoreUpdate, 3000); // 스토어에 새 버전이 있으면 알림
  });
  app.on('before-quit', () => { quitting = true; });
  app.on('window-all-closed', () => { if (quitting) app.quit(); });
}

// Begent Store 업데이트 확인 (store 의 docs/UPDATE_API.md 규격). 실패는 조용히 무시한다
const STORE = 'https://store.begentgroup.com';
const STORE_SLUG = 'app-3193cc'; // 풀고
async function checkStoreUpdate() {
  try {
    const url = `${STORE}/api/v1/apps/${STORE_SLUG}/version?platform=windows&current=${encodeURIComponent(app.getVersion())}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return;
    const j = await res.json();
    if (!j.update_available || !j.latest) return;
    const pageUrl = j.latest.page_url || j.page_url || `${STORE}/app/${STORE_SLUG}`;
    const notes = String(j.latest.notes || '').trim();
    const opts = {
      type: 'info', buttons: ['확인', '나중에'], defaultId: 0, cancelId: 1, title: '풀고 업데이트',
      message: `새 버전 ${j.latest.version} 이 나왔어요 (지금 ${app.getVersion()}).`,
      detail: `스토어에서 새 버전을 받을까요?${notes ? `\n\n바뀐 점\n${notes}` : ''}`,
    };
    const { response } = win && !win.isDestroyed() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    if (response === 0) shell.openExternal(pageUrl);
  } catch { /* 무시 */ }
}

function isOurs(url) {
  try { return new URL(url).origin === ORIGIN; } catch { return false; }
}
// Begent 계정 로그인(SSO) 화면은 창 안에서 연다 (로그인 → 풀고로 돌아옴)
function isSso(url) {
  try { return new URL(url).origin === 'https://sso.begentgroup.com'; } catch { return false; }
}
function trusted(e) {
  const url = e.senderFrame?.url || '';
  return isOurs(url) || url.startsWith('file:');
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 520,
    show: false,
    title: '풀고',
    icon: ICON,
    backgroundColor: '#f6f7f9',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false, // 트레이에 있어도 실시간 연결 유지
      autoplayPolicy: 'no-user-gesture-required', // 전화 벨소리
      spellcheck: false,
    },
  });
  // 웹앱이 PC 앱인 걸 알 수 있게
  win.webContents.setUserAgent(`${win.webContents.getUserAgent()} PulgoDesktop/${app.getVersion()}`);
  win.once('ready-to-show', () => win.show());

  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!trayNoticeShown && tray) {
      trayNoticeShown = true;
      tray.displayBalloon({ title: '풀고가 백그라운드에서 실행 중이에요', content: '메시지와 전화를 계속 받습니다. 끄려면 트레이 아이콘을 오른쪽 클릭해 종료하세요.', iconType: 'info' });
    }
  });

  const wc = win.webContents;
  wc.on('will-navigate', (e, url) => {
    if (isOurs(url) || isSso(url) || url.startsWith('file:')) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) shell.openExternal(url);
  });
  wc.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  wc.on('did-fail-load', (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 || url.startsWith('file:')) return;
    win.loadFile(path.join(__dirname, 'offline.html'), { query: { server: SERVER, error: desc } });
  });
  wc.on('render-process-gone', () => setTimeout(() => win && !win.isDestroyed() && win.loadURL(SERVER), 1000));
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F5') { wc.reload(); e.preventDefault(); }
    if (input.key === 'F11') { win.setFullScreen(!win.isFullScreen()); e.preventDefault(); }
    if (input.control && input.shift && input.key.toLowerCase() === 'i') { wc.toggleDevTools(); e.preventDefault(); }
  });
  win.loadURL(SERVER);
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function setupSession() {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(isOurs(details.requestingUrl || wc.getURL()) && ALLOWED_PERMISSIONS.has(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => isOurs(origin) && ALLOWED_PERMISSIONS.has(permission));
  // 화면 공유: 화면/창 목록에서 고르기
  ses.setDisplayMediaRequestHandler(async (request, callback) => {
    try {
      if (!isOurs(request.securityOrigin || request.frame?.url || '')) return callback({});
      const sources = (await desktopCapturer.getSources({ types: ['screen', 'window'] }))
        .filter((s) => !win || s.id !== win.getMediaSourceId())
        .slice(0, 10);
      if (!sources.length) return callback({});
      const names = sources.map((s, i) => (s.id.startsWith('screen') ? `🖥 화면 ${i + 1}` : `🪟 ${s.name.slice(0, 40)}`));
      const { response } = await dialog.showMessageBox(win, {
        type: 'question', title: '화면 공유', message: '공유할 화면이나 창을 고르세요',
        buttons: [...names, '취소'], cancelId: names.length, noLink: true,
      });
      callback(response < sources.length ? { video: sources[response] } : {});
    } catch (e) {
      console.error('화면 공유 실패', e);
      callback({});
    }
  });
}

let unreadBadge = null;
function badgeImage() {
  if (unreadBadge) return unreadBadge;
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const a = Math.max(0, Math.min(1, size / 2 - Math.hypot(x + 0.5 - size / 2, y + 0.5 - size / 2)));
    const i = (y * size + x) * 4; // BGRA
    buf[i] = 0x26; buf[i + 1] = 0x26; buf[i + 2] = 0xdc; buf[i + 3] = Math.round(a * 255);
  }
  unreadBadge = nativeImage.createFromBitmap(buf, { width: size, height: size });
  return unreadBadge;
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 32, height: 32, quality: 'best' }));
  tray.setToolTip('풀고');
  tray.on('click', showWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '풀고 열기', click: showWindow },
    { type: 'separator' },
    { label: '종료', click: () => { quitting = true; app.quit(); } },
  ]));
}

// ---- 웹앱에서 부르는 다리 (preload.js 의 window.PulgoDesktop) ----
ipcMain.on('notify', (e, title, body) => {
  if (!trusted(e) || !Notification.isSupported()) return;
  if (win && win.isVisible() && win.isFocused()) return;
  const n = new Notification({ title: String(title).slice(0, 100), body: String(body).slice(0, 300), icon: ICON });
  n.on('click', showWindow);
  n.show();
  if (win && !win.isFocused()) win.flashFrame(true);
});
ipcMain.on('open-url', (e, url) => {
  if (trusted(e) && /^https?:\/\//i.test(String(url))) shell.openExternal(String(url));
});
ipcMain.on('set-unread', (e, n) => {
  if (!trusted(e) || !win || win.isDestroyed()) return;
  const k = Math.max(0, Math.floor(Number(n)) || 0);
  tray?.setToolTip(k ? `풀고 · 안 읽은 메시지 ${k}개` : '풀고');
  win.setOverlayIcon(k ? badgeImage() : null, k ? `안 읽은 메시지 ${k}개` : '');
  if (!k) win.flashFrame(false);
});
ipcMain.on('retry', (e) => { if (trusted(e)) win.loadURL(SERVER); });
