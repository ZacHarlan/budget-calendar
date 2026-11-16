import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, Menu, type NativeImage, nativeImage, Notification, shell, Tray } from 'electron';
import electronUpdater from 'electron-updater';
import { prepareAppFolder, resolveAppHome } from '../server/appFolder';
import { type RunningServer, startServer } from '../server/server';
import { canOpenOutside, createLifecycle, isAppAddress, managesLoginItem, restartLabel, startProblem, startsHidden, syncNotice, TRAY, trayPhotoVersion, updateReadyNotice, updatesEnabled } from './shell';

/**
 * Budget Calendar as a desktop app (Electron): the same server as `npm
 * start` (server/server.ts) on the person's own folder, and a window on it.
 *
 *  - The menu bar (Mac) or tray (Windows) icon: Open, Sync now, Quit.
 *  - Closing the window keeps the app running there — the scheduled sync,
 *    the morning email and receipts carry on; Quit stops it, letting paid-for
 *    background work finish first (startServer's close).
 *  - What needs attention is shown as a notification on the computer, once
 *    a day (server/alerts/alertService.ts decides what and when; a click
 *    opens the window).
 *  - One copy at a time: opening it again shows the window.
 *  - Opens at login (Settings › General can turn that off), only as the
 *    installed app on its own folder; at login it starts in the menu bar.
 *  - The window shows only the app's own address; any other link opens in
 *    the computer's browser.
 *  - With Cal shown around the app and a photo of Cal, the menu-bar/tray
 *    picture is a round crop of it (looked at again when the window is
 *    shown or hidden, and every few minutes); otherwise a calendar page.
 *  - A release build looks for updates (GitHub Releases) and downloads one
 *    in the background; it installs when the app quits, or at once from the
 *    menu. The new version backs up the database before changing it
 *    (startServer, on any pending migration).
 */

const here = dirname(fileURLToPath(import.meta.url));
// Bundled into dist-desktop/ (scripts/build-desktop.mjs): the web app is in ../dist, the icons beside the bundle.
const STATIC_DIR = join(here, '../dist');
const ICONS = join(here, 'icons');
const MAC = process.platform === 'darwin';
/** How often a running app looks for a new version. */
const UPDATE_EVERY_MS = 6 * 3_600_000;
/** How often the menu-bar/tray picture is looked at again (Cal's photo, or the switch, may have changed). */
const TRAY_PICTURE_EVERY_MS = 5 * 60_000;
/** The round crop's size in pixels: 16 points on a Retina menu bar. */
const TRAY_PIXELS = 32;

let running: RunningServer | null = null;
/** The server starting (null if it couldn't): a quit mid-start waits for it, then closes it. */
let starting: Promise<RunningServer | null> = Promise.resolve(null);
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
/** Windows may really close now (not just hide). */
let quitting = false;
/** Quitting in order — the server finishes, then the app quits or the update installs (desktop/shell.ts). */
const life = createLifecycle({
  close: async () => {
    const server = await starting;
    await server?.close();
  },
  quit: () => app.quit(),
  install: () => electronUpdater.autoUpdater.quitAndInstall(false, true),
});
/** A downloaded update's version, waiting to install. */
let updateReady: string | null = null;

if (!app.requestSingleInstanceLock()) app.quit();
else void main();

async function main(): Promise<void> {
  app.on('second-instance', () => openWindow());
  app.on('activate', () => openWindow());
  // Every window closed: it keeps running in the menu bar / tray.
  app.on('window-all-closed', () => undefined);
  // Quitting waits for the server to finish (paid-for work, the database), then quits for real — through
  // Electron's own steps, so an update downloaded meanwhile installs on the way out. (From 'will-quit',
  // a second app.quit() is ignored in Electron 44; from here it isn't.)
  app.on('before-quit', (event) => {
    quitting = true;
    if (!life.beforeQuit()) event.preventDefault();
  });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => app.quit());

  await app.whenReady();
  const home = resolveAppHome();
  const login = managesLoginItem({ packaged: app.isPackaged, home: home.source });
  starting = (async () => {
    try {
      const envPath = prepareAppFolder(home.folder);
      return await startServer({
        envPath,
        staticDir: STATIC_DIR,
        portFallback: true,
        ...(login && { desktop: { setOpenAtLogin: (on: boolean) => app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] }) } }),
        // The day's alerts, as a notification on the computer (a click opens the app).
        notify: (notice) => {
          // Said in the log without its words (they carry names and amounts), so a missing notification can be traced.
          console.info(`[desktop] notification: the day's alerts ${Notification.isSupported() ? 'shown' : 'not shown — this computer has notifications off for apps like this'}`);
          notify(notice.body, notice.title, () => openWindow());
        },
      });
    } catch (error) {
      dialog.showErrorBox('Budget Calendar couldn’t start', startProblem(error instanceof Error ? error.message : String(error), join(home.folder, 'logs')));
      return null;
    }
  })();
  running = await starting;
  if (!running) {
    app.quit();
    return;
  }
  // Asked to quit while starting: it's on its way out.
  if (life.stopping) return;
  createTray();
  startUpdates(home.source);
  if (startsHidden(process.argv, MAC && app.getLoginItemSettings().wasOpenedAtLogin === true)) {
    if (MAC) app.dock?.hide();
  } else {
    openWindow();
  }
}

function openWindow(): void {
  if (!running) return;
  if (MAC) void app.dock?.show();
  if (win && !win.isDestroyed()) {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
    return;
  }
  const appUrl = running.url;
  const window = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 360,
    minHeight: 480,
    title: 'Budget Calendar',
    show: false,
    backgroundColor: '#f1f5f9',
    autoHideMenuBar: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  win = window;
  window.once('ready-to-show', () => window.show());
  // Settings may have changed Cal's photo or the switch: look again when the window comes and goes.
  window.on('show', () => void refreshTrayPicture());
  window.on('hide', () => void refreshTrayPicture());
  // New windows (target=_blank, window.open) open in the computer's browser — web pages and email only.
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (canOpenOutside(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  // The window stays on the app; anywhere else (a store's page, Google's sign-in) opens outside.
  window.webContents.on('will-navigate', (event, url) => {
    if (isAppAddress(url, appUrl)) return;
    event.preventDefault();
    if (canOpenOutside(url)) void shell.openExternal(url);
  });
  // Closing hides it: the app carries on in the menu bar / tray until Quit.
  window.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    window.hide();
    if (MAC) app.dock?.hide();
  });
  window.on('closed', () => {
    if (win === window) win = null;
  });
  void window.loadURL(appUrl);
}

/** The calendar page — Mac: a black "template" picture the menu bar tints; Windows: the coloured one. */
function calendarIcon(): NativeImage {
  const icon = nativeImage.createFromPath(join(ICONS, MAC ? 'trayTemplate.png' : 'tray.png'));
  if (MAC) icon.setTemplateImage(true);
  return icon;
}

/** Cal's photo cut to a circle, drawn by a hidden window's canvas (Electron's images can't be masked themselves). */
async function roundPicture(bytes: Buffer, mime: string): Promise<NativeImage> {
  const drawer = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  try {
    await drawer.loadURL('data:text/html;charset=utf-8,<!doctype html><title>picture</title>');
    const size = TRAY_PIXELS;
    const png = (await drawer.webContents.executeJavaScript(
      `(async () => {
        const img = new Image();
        img.src = ${JSON.stringify(`data:${mime};base64,${bytes.toString('base64')}`)};
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = ${size};
        const draw = canvas.getContext('2d');
        draw.beginPath();
        draw.arc(${size / 2}, ${size / 2}, ${size / 2}, 0, Math.PI * 2);
        draw.clip();
        const side = Math.min(img.naturalWidth, img.naturalHeight);
        draw.drawImage(img, (img.naturalWidth - side) / 2, (img.naturalHeight - side) / 2, side, side, 0, 0, ${size}, ${size});
        return canvas.toDataURL('image/png');
      })()`,
    )) as string;
    return nativeImage.createFromBuffer(Buffer.from(png.slice(png.indexOf(',') + 1), 'base64'), { scaleFactor: 2 });
  } finally {
    drawer.destroy();
  }
}

let trayShows: string | null | undefined;

/** The menu-bar/tray picture: Cal's photo when shown around the app (desktop/shell.ts's trayPhotoVersion), else the calendar page. */
async function refreshTrayPicture(): Promise<void> {
  if (!running || !tray) return;
  try {
    const [settings, list] = await Promise.all([
      fetch(`${running.url}/api/rpc/getSettings`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"args":[]}' }).then((response) => response.json() as Promise<{ result?: { cal?: { around?: boolean } } }>),
      fetch(`${running.url}/api/cal/media`).then((response) => response.json() as Promise<{ media: { slot: string; version: string; mime: string }[] }>),
    ]);
    const version = trayPhotoVersion({ around: settings.result?.cal?.around ?? true, media: list.media });
    if (version === trayShows) return;
    if (!version) {
      tray.setImage(calendarIcon());
    } else {
      const photo = await fetch(`${running.url}/api/cal/media/photo`);
      tray.setImage(await roundPicture(Buffer.from(await photo.arrayBuffer()), photo.headers.get('content-type') ?? 'image/jpeg'));
    }
    trayShows = version;
    console.info(`[desktop] menu-bar picture: ${version ? 'Cal’s photo' : 'the calendar page'}`);
  } catch (error) {
    console.warn(`[desktop] menu-bar picture: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function createTray(): void {
  tray = new Tray(calendarIcon());
  void refreshTrayPicture();
  setInterval(() => void refreshTrayPicture(), TRAY_PICTURE_EVERY_MS).unref();
  tray.setToolTip(TRAY.tooltip);
  setMenu();
  // Windows: a click opens the window; the menu is on right-click.
  if (!MAC) tray.on('click', () => openWindow());
}

let syncing = false;

function setMenu(): void {
  tray?.setContextMenu(
    Menu.buildFromTemplate([
      { label: TRAY.open, click: () => openWindow() },
      { label: syncing ? TRAY.syncing : TRAY.sync, enabled: !syncing, click: () => void syncNow() },
      { type: 'separator' },
      // The server finishes first (desktop/shell.ts's createLifecycle), then the installer takes over and opens the new version.
      ...(updateReady ? [{ label: restartLabel(updateReady), click: () => void restartToUpdate() }] : []),
      { label: TRAY.quit, click: () => app.quit() },
    ]),
  );
}

function notify(body: string, title = 'Budget Calendar', onClick?: () => void): void {
  if (!Notification.isSupported()) return;
  const notification = new Notification({ title, body });
  if (onClick) notification.on('click', onClick);
  notification.show();
}

/** Updates, where this copy may have them (desktop/shell.ts's updatesEnabled): checked now and every few hours; problems go to the log. */
function startUpdates(home: ReturnType<typeof resolveAppHome>['source']): void {
  let allowed: { mac?: boolean; win?: boolean } | undefined;
  try {
    allowed = (JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as { budgetCalendar?: { updates?: { mac?: boolean; win?: boolean } } }).budgetCalendar?.updates;
  } catch {
    allowed = undefined;
  }
  const hasFeed = app.isPackaged && existsSync(join(process.resourcesPath, 'app-update.yml'));
  if (!updatesEnabled({ packaged: app.isPackaged, home, hasFeed, platform: process.platform, allowed })) return;
  const { autoUpdater } = electronUpdater;
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.logger = { info: (text) => console.info(`[update] ${String(text)}`), warn: (text) => console.warn(`[update] ${String(text)}`), error: (text) => console.warn(`[update] ${String(text)}`), debug: () => undefined };
  autoUpdater.on('update-downloaded', (info) => {
    updateReady = info.version;
    setMenu();
    notify(updateReadyNotice(info.version));
  });
  const check = () => void autoUpdater.checkForUpdates().catch((error: unknown) => console.warn(`[update] check failed: ${error instanceof Error ? error.message : String(error)}`));
  check();
  setInterval(check, UPDATE_EVERY_MS).unref();
}

/** Restart to update: windows may close for real (a Mac update closes them first), the server finishes, then the installer runs. */
async function restartToUpdate(): Promise<void> {
  quitting = true;
  await life.restartToUpdate();
}

async function syncNow(): Promise<void> {
  // Never once shutting down: the server is finishing up.
  if (!running || syncing || life.stopping) return;
  syncing = true;
  setMenu();
  const outcome = await running.syncNow();
  syncing = false;
  setMenu();
  notify(syncNotice(outcome));
  // New rows: the open window shows them.
  if (outcome.ok && outcome.imported > 0 && win && !win.isDestroyed()) win.webContents.reload();
}
