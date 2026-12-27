// 웹앱에 PC 앱 기능을 window.PulgoDesktop 으로 열어 준다 (Android 의 PulgoNative 와 같은 이름)
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('PulgoDesktop', {
  notify: (title, body) => ipcRenderer.send('notify', String(title || ''), String(body || '')),
  openUrl: (url) => ipcRenderer.send('open-url', String(url || '')),
  /** 질문 글을 Claude 웹으로 (글은 웹앱이 이미 클립보드에 복사해 둠) */
  askClaude: (text) => {
    const t = String(text || '');
    ipcRenderer.send('open-url', `https://claude.ai/new${t.length <= 6000 ? `?q=${encodeURIComponent(t)}` : ''}`);
  },
  setUnread: (n) => ipcRenderer.send('set-unread', Number(n) || 0),
  retry: () => ipcRenderer.send('retry'),
});
