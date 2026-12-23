// ╔══════════════════════════════════════════════════════════════════════╗
// ║ preload.js — ponte segura entre a tela do caixa e o Electron        ║
// ╚══════════════════════════════════════════════════════════════════════╝

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pdv', {
  read: (name, fallback) => ipcRenderer.invoke('store:read', name, fallback),
  write: (name, data) => ipcRenderer.invoke('store:write', name, data),
  auditAppend: (entry) => ipcRenderer.invoke('audit:append', entry),
  auditRead: () => ipcRenderer.invoke('audit:read'),
  api: (req) => ipcRenderer.invoke('api:request', req),
  activate: (req) => ipcRenderer.invoke('activation:activate', req),
  rememberLogin: (data) => ipcRenderer.invoke('auth:remember', data),
  offlineLogin: (data) => ipcRenderer.invoke('auth:offline', data),
  knownUsers: () => ipcRenderer.invoke('auth:known'),
  printers: () => ipcRenderer.invoke('printers:list'),
  printHtml: (data) => ipcRenderer.invoke('print:html', data),
  openWhatsApp: (url) => ipcRenderer.invoke('share:whatsapp', { url }),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  info: () => ipcRenderer.invoke('app:info'),
  quit: () => ipcRenderer.invoke('app:quit'),
});
