import { join } from 'node:path';
import { describe, expect, test } from 'vitest';
import { allowAdHocSignOnPullRequest, builderConfig, dropEmptySigning, verifyMacSignature } from '../../electron-builder.config.mjs';

describe('the installers’ settings (electron-builder.config.mjs)', () => {
  test('on its own: a Mac dmg + zip, ad-hoc signed, and a Windows installer — published nowhere, so no update feed', () => {
    const config = builderConfig({});
    // Apple Silicon and Intel Macs both.
    expect(config.mac).toMatchObject({ target: [{ target: 'dmg', arch: ['arm64', 'x64'] }, { target: 'zip', arch: ['arm64', 'x64'] }], notarize: false });
    expect(config.win.target).toEqual(['nsis']);
    expect(config.publish).toBeUndefined();
    expect(config.extraMetadata.budgetCalendar.updates).toEqual({ mac: false, win: true });
    expect(config.asarUnpack).toContain('node_modules/@electric-sql/pglite/**/*');
  });

  test('REGRESSION: a pull request with no certificate still ad-hoc signs the Mac app', () => {
    // electron-builder skips signing on pull requests by default, which leaves
    // Electron's linker signature; codesign --verify then fails and CI cannot
    // pack the installer. A real certificate stays off a pull-request build.
    expect(allowAdHocSignOnPullRequest({})).toEqual({ CSC_FOR_PULL_REQUEST: 'true' });
    expect(allowAdHocSignOnPullRequest({ CSC_LINK: 'base64-p12' })).toEqual({ CSC_LINK: 'base64-p12' });
    expect(allowAdHocSignOnPullRequest({ CSC_FOR_PULL_REQUEST: 'false' })).toEqual({ CSC_FOR_PULL_REQUEST: 'false' });
  });

  test('REGRESSION: without a certificate the Mac app is still signed ad hoc — left unsigned, a downloaded copy says it is "damaged"', () => {
    // identity null skipped signing: the bundle kept only Electron's own linker signature, which
    // codesign --verify rejects ("code has no resources but signature indicates they must be present").
    // Ad hoc ('-') seals the whole bundle, so macOS offers Open Anyway instead. The hardened runtime
    // stays off: with an ad-hoc signature it refuses Electron's own frameworks.
    expect(builderConfig({}).mac).toMatchObject({ identity: '-', hardenedRuntime: false });
  });

  test('with a certificate: signed with the hardened runtime; notarized only with Apple’s account details too — and then Mac updates are on', () => {
    expect(builderConfig({ CSC_LINK: 'base64-p12' }).mac).toMatchObject({ identity: undefined, hardenedRuntime: true, notarize: false });
    const full = builderConfig({ CSC_LINK: 'base64-p12', APPLE_ID: 'a@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'x', APPLE_TEAM_ID: 'T' });
    expect(full.mac.notarize).toBe(true);
    expect(full.extraMetadata.budgetCalendar.updates.mac).toBe(true);
    // Apple's details without a certificate can't notarize anything.
    expect(builderConfig({ APPLE_ID: 'a@example.com', APPLE_APP_SPECIFIC_PASSWORD: 'x', APPLE_TEAM_ID: 'T' }).mac.notarize).toBe(false);
  });

  test('REGRESSION: signing settings that are set but EMPTY count as not given — and are taken out of the environment', () => {
    // The release workflow passes CSC_LINK='' when the repository has no certificate. electron-builder reads
    // the environment itself and took the empty value for a path to a certificate: the first release's Mac
    // build stopped with "<the project folder> not a file", and no Mac installer was made.
    const env: Record<string, string | undefined> = { CSC_LINK: '', CSC_KEY_PASSWORD: '', CSC_NAME: '  ', APPLE_ID: '', APPLE_APP_SPECIFIC_PASSWORD: '', APPLE_TEAM_ID: '', GITHUB_REPOSITORY: 'someone/budget-calendar', PATH: '' };
    expect(dropEmptySigning(env)).toBe(env);
    expect(Object.keys(env).sort()).toEqual(['GITHUB_REPOSITORY', 'PATH']);
    expect(builderConfig(env).mac).toMatchObject({ identity: '-', hardenedRuntime: false, notarize: false });
    // A real certificate is left exactly as it was.
    const real = { CSC_LINK: 'base64-p12', CSC_KEY_PASSWORD: 'secret', APPLE_ID: '' };
    expect(dropEmptySigning(real)).toEqual({ CSC_LINK: 'base64-p12', CSC_KEY_PASSWORD: 'secret' });
    // Even unasked, an empty certificate never switches signing on.
    expect(builderConfig({ CSC_LINK: '', CSC_NAME: ' ' }).mac).toMatchObject({ identity: '-', hardenedRuntime: false });
  });

  test('in GitHub Actions: published to that repository’s Releases as a draft the owner publishes', () => {
    expect(builderConfig({ GITHUB_REPOSITORY: 'someone/budget-calendar' }).publish).toEqual([{ provider: 'github', owner: 'someone', repo: 'budget-calendar', releaseType: 'draft' }]);
    expect(builderConfig({ GITHUB_REPOSITORY: 'not-a-repo' }).publish).toBeUndefined();
  });

  test('every build checks the Mac app’s signature once it’s signed — before it is packed or uploaded — and stops on a broken one', () => {
    expect(builderConfig({}).afterSign).toBe(verifyMacSignature);
    expect(builderConfig({ CSC_LINK: 'base64-p12' }).afterSign).toBe(verifyMacSignature);

    const calls: string[][] = [];
    const context = (platform: string) => ({ electronPlatformName: platform, appOutDir: 'release/mac-arm64', packager: { appInfo: { productFilename: 'Budget Calendar' } } });
    verifyMacSignature(context('darwin'), (command, args) => {
      calls.push([command, ...args]);
    });
    expect(calls).toEqual([['codesign', '--verify', '--deep', '--strict', '--verbose=2', join('release/mac-arm64', 'Budget Calendar.app')]]);

    const refused = () => {
      throw Object.assign(new Error('Command failed'), { stderr: Buffer.from('Budget Calendar.app: code has no resources but signature indicates they must be present') });
    };
    expect(() => verifyMacSignature(context('darwin'), refused)).toThrow(/would say it is damaged[\s\S]*code has no resources/);
    // Windows has nothing to check.
    expect(() => verifyMacSignature(context('win32'), refused)).not.toThrow();
  });
});
