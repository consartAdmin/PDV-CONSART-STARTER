// ╔══════════════════════════════════════════════════════════════════════╗
// ║ Consart Starter — Frente de Caixa (processo principal do Electron)  ║
// ║ Guarda config, catálogo e fila de vendas no PC; fala com o ERP;     ║
// ║ imprime o cupom.                                                     ║
// ╚══════════════════════════════════════════════════════════════════════╝

const { app, BrowserWindow, Menu, ipcMain, shell, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const DATA_DIR = () => path.join(app.getPath('userData'), 'dados');
const STORE_FILES = new Set(['config', 'catalog', 'queue', 'session', 'history', 'users', 'favorites', 'parked', 'parked-outbox']);

function storePath(name) {
  if (!STORE_FILES.has(name)) throw new Error(`Arquivo inválido: ${name}`);
  return path.join(DATA_DIR(), `${name}.json`);
}

function readStore(name, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(storePath(name), 'utf8'));
  } catch {
    return fallback;
  }
}

// Grava em arquivo temporário e renomeia: não corrompe a fila se o PC desligar.
function writeStore(name, data) {
  fs.mkdirSync(DATA_DIR(), { recursive: true });
  const file = storePath(name);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file);
  return true;
}

let mainWindow;

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1366,
    height: 768,
    minWidth: 1200,
    minHeight: 700,
    autoHideMenuBar: true,
    backgroundColor: '#07160e',
    title: 'Consart Starter — Frente de Caixa',
    icon: path.join(__dirname, 'assets', 'icon.ico'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // Sem o menu padrão do Electron: os atalhos dele (Ctrl+R recarrega e perde a venda em andamento,
  // Ctrl+W fecha o caixa, Alt/F10 abrem o menu escondido) brigavam com os atalhos do PDV.
  // Copiar/colar nos campos segue funcionando no Windows sem o menu.
  Menu.setApplicationMenu(null);
  mainWindow.maximize();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

/* ── Armazenamento local ───────────────────────────────────────────── */
ipcMain.handle('store:read', (_e, name, fallback) => readStore(name, fallback));
ipcMain.handle('store:write', (_e, name, data) => writeStore(name, data));

/* Registro de quem alterou preço, desconto e liberações: só acrescenta linhas, a tela não apaga nem reescreve */
const AUDIT_FILE = () => path.join(DATA_DIR(), 'registro.jsonl');
const AUDIT_MAX_READ = 10000;
ipcMain.handle('audit:append', (_e, entry) => {
  fs.mkdirSync(DATA_DIR(), { recursive: true });
  fs.appendFileSync(AUDIT_FILE(), `${JSON.stringify(entry)}\n`);
  return true;
});
ipcMain.handle('audit:read', () => {
  let text = '';
  try { text = fs.readFileSync(AUDIT_FILE(), 'utf8'); } catch { return []; }
  // Linha cortada (PC desligou no meio da gravação) não derruba o resto
  return text.split('\n').filter(Boolean).slice(-AUDIT_MAX_READ).flatMap((line) => { try { return [JSON.parse(line)]; } catch { return []; } });
});

/* Resposta que não é JSON (página HTML de erro do servidor/gateway): vira uma frase legível */
function plainError(text, status, who) {
  const t = String(text || '').trim();
  if (!t) return status >= 400 ? `${who} respondeu HTTP ${status} sem descrição.` : null;
  if (/^\s*</.test(t)) {
    const title = (t.match(/<title>([^<]{1,120})<\/title>/i) || [])[1];
    return `${who} respondeu HTTP ${status}${title ? ` (${title.trim()})` : ''}: o servidor está fora do ar ou reiniciando. Tente de novo em instantes.`;
  }
  return t.slice(0, 300);
}

/* Falha de rede com o motivo em português (DNS, recusa, certificado, tempo esgotado) */
function offlineMessage(error, who) {
  const code = error?.cause?.code || error?.code || '';
  const why = error?.name === 'AbortError' ? 'o servidor demorou demais para responder'
    : code === 'ENOTFOUND' || code === 'EAI_AGAIN' ? 'endereço não encontrado (DNS) — confira a internet'
    : code === 'ECONNREFUSED' ? 'conexão recusada pelo servidor'
    : code === 'ECONNRESET' ? 'a conexão caiu no meio'
    : /CERT|SSL|TLS/i.test(code) ? 'problema no certificado de segurança (confira a data e hora do PC)'
    : error?.message || 'sem resposta';
  return `Sem conexão com ${who}: ${why}.`;
}

/* ── API do ERP (feita aqui para não depender de CORS) ─────────────── */
ipcMain.handle('api:request', async (_e, { method = 'GET', url, token, body, timeoutMs = 15000 }) => {
  const config = readStore('config', {}) || {};
  const base = String(config.apiUrl || '').replace(/\/+$/, '');
  if (!base) return { ok: false, offline: true, status: 0, data: { message: 'Endereço do ERP não configurado.' } };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // Redirecionamentos seguidos à mão: o fetch troca POST por GET num 301/302, e o login
    // chegava ao ERP como GET (resposta "Faça login no caixa"). Aqui método e corpo se mantêm.
    let target = `${base}${url}`;
    let res;
    for (let hop = 0; ; hop += 1) {
      res = await fetch(target, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: controller.signal,
      });
      const location = res.headers.get('location');
      if (![301, 302, 303, 307, 308].includes(res.status) || !location || hop >= 4) break;
      const next = new URL(location, target);
      if (next.origin !== new URL(target).origin && !(next.host === new URL(target).host && next.protocol === 'https:')) break;
      target = next.href;
      // O ERP mudou de endereço (ex.: http → https): grava o novo para as próximas chamadas
      if (target.endsWith(url) && (res.status === 301 || res.status === 308)) {
        const newBase = target.slice(0, -url.length).replace(/\/+$/, '');
        if (newBase && newBase !== base) writeStore('config', { ...config, apiUrl: newBase });
      }
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { message: plainError(text, res.status, 'O ERP') }; }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    return { ok: false, offline: true, status: 0, data: { message: offlineMessage(error, 'o ERP') } };
  } finally {
    clearTimeout(timer);
  }
});

/* ── Ativação por chave do PDV (api-consart-fiscal) ─────────────────── */
// Um único instalador para todos os clientes: a chave diz de qual empresa é o caixa e qual é o ERP dela.
const DEFAULT_FISCAL_URL = 'https://api.producao.consart.com.br';

ipcMain.handle('activation:activate', async (_e, { key, fiscalUrl, timeoutMs = 15000 }) => {
  const base = String(fiscalUrl || DEFAULT_FISCAL_URL).replace(/\/+$/, '');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${base}/v1/pdv/activate`, {
      method: 'POST',
      headers: { 'x-pdv-key': String(key || '').trim() },
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { message: plainError(text, res.status, 'A Consart') }; }
    return { ok: res.ok, status: res.status, data };
  } catch (error) {
    return { ok: false, offline: true, status: 0, data: { message: offlineMessage(error, 'a Consart') } };
  } finally {
    clearTimeout(timer);
  }
});

/* ── Login sem internet: hash da última senha válida (scrypt) ──────── */
ipcMain.handle('auth:remember', (_e, { username, password, user }) => {
  const users = readStore('users', {}) || {};
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(String(password), salt, 32).toString('hex');
  users[String(username).toLowerCase()] = { salt, hash, user, savedAt: new Date().toISOString() };
  writeStore('users', users);
  return true;
});

ipcMain.handle('auth:offline', (_e, { username, password }) => {
  const users = readStore('users', {}) || {};
  const entry = users[String(username).toLowerCase()];
  if (!entry) return null;
  const hash = crypto.scryptSync(String(password), entry.salt, 32);
  const ok = crypto.timingSafeEqual(hash, Buffer.from(entry.hash, 'hex'));
  return ok ? entry.user : null;
});

// Quem já entrou neste caixa (sem senha nem hash): lista de usuários quando o ERP não informa a dele
ipcMain.handle('auth:known', () => Object.values(readStore('users', {}) || {})
  .map(({ user }) => ({ username: user?.username, full_name: user?.full_name, role: user?.role }))
  .filter((u) => u.username));

/* ── Impressão do cupom (80 ou 58 mm, Ajustes → Impressão) ────────────────────────────────────── */
ipcMain.handle('printers:list', async () => {
  if (!mainWindow) return [];
  const list = await mainWindow.webContents.getPrintersAsync();
  return list.map((p) => ({ name: p.name, isDefault: p.isDefault }));
});

ipcMain.handle('print:html', async (_e, { html, printer, paper }) => {
  const paperMm = Number(paper) === 58 ? 58 : 80;
  const win = new BrowserWindow({ show: false, width: 320, height: 600, webPreferences: { sandbox: true } });
  try {
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    return await new Promise((resolve) => {
      win.webContents.print(
        {
          silent: Boolean(printer),
          deviceName: printer || undefined,
          printBackground: true,
          margins: { marginType: 'none' },
          pageSize: { width: paperMm * 1000, height: 297000 },
        },
        (success, reason) => resolve({ ok: success, reason }),
      );
    });
  } finally {
    setTimeout(() => win.destroy(), 1000);
  }
});

/* Link do comprovante: abre o WhatsApp (só endereços do WhatsApp) e copia o link */
ipcMain.handle('share:whatsapp', async (_e, { url }) => {
  const u = new URL(String(url || ''));
  if (u.protocol !== 'https:' || !['wa.me', 'api.whatsapp.com'].includes(u.hostname)) return { ok: false };
  await shell.openExternal(u.href);
  return { ok: true };
});
ipcMain.handle('clipboard:write', (_e, text) => { clipboard.writeText(String(text || '')); return { ok: true }; });

ipcMain.handle('app:info', () => ({ version: app.getVersion(), dataDir: DATA_DIR() }));
ipcMain.handle('app:quit', () => app.quit());

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
