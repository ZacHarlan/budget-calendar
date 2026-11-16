import { describe, expect, test } from 'vitest';
import { createLifecycle, canOpenOutside, isAppAddress, managesLoginItem, restartLabel, startProblem, startsHidden, syncNotice, trayPhotoVersion, updateReadyNotice, updatesEnabled } from '../../desktop/shell';

describe('the desktop app’s decisions', () => {
  test('the window keeps only the app’s own address; other web pages and email open outside — never a file or a custom scheme', () => {
    const app = 'http://localhost:5180';
    expect(isAppAddress('http://localhost:5180/reports?x=1', app)).toBe(true);
    expect(isAppAddress('http://localhost:5181/', app)).toBe(false);
    expect(isAppAddress('http://127.0.0.1:5180/', app)).toBe(false);
    expect(isAppAddress('https://accounts.google.com/o/oauth2', app)).toBe(false);
    expect(isAppAddress('not a url', app)).toBe(false);
    expect(['https://fabrikamfeed.example/p/1', 'http://example.com', 'mailto:pat@example.com'].map(canOpenOutside)).toEqual([true, true, true]);
    expect(['file:///etc/passwd', 'javascript:alert(1)', 'smb://server/share', 'budget://x', ''].map(canOpenOutside)).toEqual([false, false, false, false, false]);
  });

  test('starts hidden (menu bar only) when opened at login or asked to', () => {
    expect(startsHidden(['/Applications/Budget Calendar.app/Contents/MacOS/Budget Calendar'], false)).toBe(false);
    expect(startsHidden(['Budget Calendar.exe', '--hidden'], false)).toBe(true);
    expect(startsHidden([], true)).toBe(true);
  });

  test('only the installed app on its own folder registers to open at login — never a development run or a copy on another folder', () => {
    expect(managesLoginItem({ packaged: true, home: 'user' })).toBe(true);
    expect(managesLoginItem({ packaged: false, home: 'user' })).toBe(false);
    expect(managesLoginItem({ packaged: true, home: 'BUDGET_HOME' })).toBe(false);
    expect(managesLoginItem({ packaged: true, home: 'checkout' })).toBe(false);
  });

  test('Sync now says what happened in plain words', () => {
    expect(syncNotice({ ok: true, imported: 0 })).toBe('Synced — nothing new.');
    expect(syncNotice({ ok: true, imported: 1 })).toBe('Synced — 1 new transaction.');
    expect(syncNotice({ ok: true, imported: 12 })).toBe('Synced — 12 new transactions.');
    expect(syncNotice({ ok: false, message: 'Your bank isn’t connected yet. Connect it in Settings › Bank.' })).toBe('Your bank isn’t connected yet. Connect it in Settings › Bank.');
  });

  test('a start that failed says why, and where the log is', () => {
    expect(startProblem('Budget Calendar is already open.', '/Users/x/Library/Application Support/Budget Calendar/logs')).toBe(
      'Budget Calendar is already open.\n\nDetails are in the log, in /Users/x/Library/Application Support/Budget Calendar/logs.',
    );
  });

  test('updates: only the installed app on its own folder, built for a release; on a Mac only when signed', () => {
    const base = { packaged: true, home: 'user' as const, hasFeed: true, allowed: { mac: false, win: true } };
    expect(updatesEnabled({ ...base, platform: 'win32' })).toBe(true);
    expect(updatesEnabled({ ...base, platform: 'darwin' })).toBe(false);
    expect(updatesEnabled({ ...base, platform: 'darwin', allowed: { mac: true, win: true } })).toBe(true);
    expect(updatesEnabled({ ...base, platform: 'win32', hasFeed: false })).toBe(false);
    expect(updatesEnabled({ ...base, platform: 'win32', packaged: false })).toBe(false);
    expect(updatesEnabled({ ...base, platform: 'win32', home: 'BUDGET_HOME' })).toBe(false);
    expect(updatesEnabled({ ...base, platform: 'win32', allowed: undefined })).toBe(false);
    expect(updatesEnabled({ ...base, platform: 'linux' })).toBe(false);
    expect(updateReadyNotice('1.1.0')).toBe('Version 1.1.0 is ready. It installs when you quit — or now, from Restart to update in the menu.');
    expect(restartLabel('1.1.0')).toBe('Restart to update to 1.1.0');
  });

  test('the menu-bar picture: Cal’s photo (by its version) when Cal is shown around the app, else the calendar page', () => {
    const media = [{ slot: 'idle', version: 'v-idle' }, { slot: 'photo', version: 'v-photo' }];
    expect(trayPhotoVersion({ around: true, media })).toBe('v-photo');
    expect(trayPhotoVersion({ around: false, media })).toBeNull();
    expect(trayPhotoVersion({ around: true, media: [{ slot: 'idle', version: 'v-idle' }] })).toBeNull();
  });

  describe('quitting (createLifecycle)', () => {
    const gate = () => {
      let open: () => void = () => undefined;
      const promise = new Promise<void>((resolve) => (open = resolve));
      return { promise, open };
    };

    test('a quit is held until the server has finished, then goes through; asked twice, it closes once', async () => {
      const closing = gate();
      const calls: string[] = [];
      const life = createLifecycle({ close: async () => (calls.push('close'), closing.promise), quit: () => calls.push('quit'), install: () => calls.push('install') });
      expect(life.beforeQuit()).toBe(false);
      expect(life.beforeQuit()).toBe(false);
      expect(life.stopping).toBe(true);
      expect(calls).toEqual(['close']);
      closing.open();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toEqual(['close', 'quit']);
      // The quit asked for again now: let it go.
      expect(life.beforeQuit()).toBe(true);
    });

    test('REGRESSION: Restart to update waits for the server to finish before the installer runs (it would kill the app mid-save)', async () => {
      const closing = gate();
      const calls: string[] = [];
      const life = createLifecycle({ close: async () => (calls.push('close'), closing.promise), quit: () => calls.push('quit'), install: () => calls.push('install') });
      const restarting = life.restartToUpdate();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(calls).toEqual(['close']);
      closing.open();
      await restarting;
      expect(calls).toEqual(['close', 'install']);
      // The installer's own quit then goes straight through.
      expect(life.beforeQuit()).toBe(true);
    });
  });
});
