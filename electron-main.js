// Sourcetify Desktop (Electron) — runs the local server, desktop window, system tray,
// and built-in Discord Rich Presence in one self-contained app.
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, session, dialog } = require('electron');
const crypto = require('crypto');
const path = require('path');
const { startServer, stopServer, getConfig } = require('./server');
const { createDiscordRpc } = require('./discord-rpc');

if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

// Keep hidden YouTube & audio playback active when the window is minimized or in the background.
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

const ICON_PATH = path.join(__dirname, 'public', 'icon.png');
let mainWin = null;
let tray = null;
let discordRpc = null;
let quitting = false;

function showWindow() {
  if (!mainWin) return;
  if (mainWin.isMinimized()) mainWin.restore();
  mainWin.show();
  mainWin.focus();
}

function createTray() {
  const img = nativeImage.createFromPath(ICON_PATH).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip('Sourcetify');
  tray.on('click', showWindow);
  tray.on('double-click', showWindow);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Show Sourcetify', click: showWindow },
    { label: 'Play / Pause', click: () => mainWin?.webContents.executeJavaScript('togglePlay()', true).catch(() => {}) },
    { label: 'Next Track', click: () => mainWin?.webContents.executeJavaScript('next()', true).catch(() => {}) },
    { type: 'separator' },
    { label: 'Quit Sourcetify', click: () => { quitting = true; app.quit(); } },
  ]));
}

app.on('second-instance', showWindow);

app.whenReady().then(async () => {
  const cfg = getConfig();
  discordRpc = createDiscordRpc(cfg.discordAppId || '');
  const desktopToken = crypto.randomBytes(24).toString('hex');

  let info;
  try {
    info = await startServer({ desktopToken, discordRpc, fallbackPort: true });
  } catch (e) {
    dialog.showErrorBox('Sourcetify could not start', e.message);
    app.quit();
    return;
  }

  // Use a standard Chrome user agent so YouTube embeds and audio providers behave identically to Chrome.
  const cleanUA = session.defaultSession.getUserAgent()
    .replace(/\s*Electron\/\S+/g, '')
    .replace(/\s*sourcetify\/\S+/gi, '');
  session.defaultSession.setUserAgent(cleanUA);

  // Authenticate only requests from this desktop window to our local server automatically.
  const localFilter = {
    urls: [`http://localhost:${info.port}/*`, `http://127.0.0.1:${info.port}/*`],
  };
  session.defaultSession.webRequest.onBeforeSendHeaders(localFilter, (details, callback) => {
    details.requestHeaders['x-sourcetify-desktop'] = desktopToken;
    callback({ requestHeaders: details.requestHeaders });
  });

  mainWin = new BrowserWindow({
    width: 1220,
    height: 820,
    minWidth: 380,
    minHeight: 560,
    title: 'Sourcetify',
    backgroundColor: '#0e0b0a',
    icon: ICON_PATH,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });

  mainWin.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });

  createTray();
  mainWin.loadURL(`http://localhost:${info.port}`);
  mainWin.on('closed', () => { mainWin = null; });
});

app.on('window-all-closed', () => {
  quitting = true;
  if (process.platform !== 'darwin') app.quit();
});

let didCleanup = false;
app.on('before-quit', (e) => {
  if (didCleanup) return;
  didCleanup = true;
  e.preventDefault();
  if (discordRpc) discordRpc.stop();
  Promise.race([stopServer().catch(() => {}), new Promise((r) => setTimeout(r, 1500))])
    .finally(() => app.exit(0));
});
