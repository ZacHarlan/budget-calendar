/**
 * The desktop app's installers (npm run desktop:dist; the release workflow):
 * a Mac .dmg (+ the .zip Mac updates use) and a Windows installer, built from
 * dist/ (the web app) and dist-desktop/ (desktop/main.ts + the server).
 *
 * What switches on by itself, from the environment:
 *  - Mac signing when a certificate is given (CSC_LINK / CSC_NAME — the Apple
 *    Developer Program), notarizing when Apple's account details are too.
 *    Without them the Mac app is signed ad hoc: macOS can't say who made it,
 *    so the first open is allowed in System Settings › Privacy & Security ›
 *    Open Anyway. (Left fully unsigned, a downloaded copy says it's "damaged".)
 *  - Publishing to GitHub Releases, as a DRAFT the owner reviews and
 *    publishes, when GITHUB_REPOSITORY is set (it is in GitHub Actions); that
 *    also tells the installed app where to look for updates.
 *  - Updates on the Mac only when it's signed (an unsigned Mac app can't
 *    install them); on Windows whenever there's a place to look.
 * A signing setting that is set but empty counts as not given, and is removed
 * from the environment before electron-builder reads it (`dropEmptySigning`).
 * Windows stays unsigned (the owner's choice): SmartScreen warns once.
 * Every Mac build checks its signature before it's packed or uploaded
 * (`verifyMacSignature`), so a broken one can never ship.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * electron-builder's afterSign hook: the signed Mac app must pass
 * codesign --verify --deep --strict, or the build stops — a downloaded copy
 * with a broken signature says it's "damaged", with no way past that but a
 * Terminal command. `run` stands in for execFileSync in tests.
 *
 * @param {{ electronPlatformName: string; appOutDir: string; packager: { appInfo: { productFilename: string } } }} context
 * @param {(command: string, args: string[], options: object) => unknown} [run]
 */
export function verifyMacSignature(context, run = execFileSync) {
  if (context.electronPlatformName !== 'darwin') return;
  const app = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`);
  try {
    run('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { stdio: 'pipe' });
  } catch (caught) {
    const said = caught?.stderr?.toString().trim() || String(caught);
    throw new Error(`The Mac app's signature doesn't hold up, so a downloaded copy would say it is damaged:\n${said}`);
  }
  console.info(`  • signature checked  file=${app}`);
}

/** What electron-builder reads from the environment by itself for signing and notarizing. */
const SIGNING_KEYS = ['CSC_LINK', 'CSC_KEY_PASSWORD', 'CSC_NAME', 'APPLE_ID', 'APPLE_APP_SPECIFIC_PASSWORD', 'APPLE_TEAM_ID'];

/**
 * A signing setting that is set but empty is taken out of the environment.
 * The release workflow passes them all, empty when the repository has no
 * certificate — and electron-builder, which reads the environment itself,
 * takes an empty CSC_LINK for the path of a certificate ("… not a file"),
 * so the Mac build stopped before making an installer.
 *
 * @param {Record<string, string | undefined>} env
 */
export function dropEmptySigning(env) {
  for (const key of SIGNING_KEYS) if (env[key] !== undefined && env[key].trim() === '') delete env[key];
  return env;
}

/**
 * electron-builder skips code signing on pull requests unless
 * CSC_FOR_PULL_REQUEST is set. That skip is meant to keep a real
 * certificate off a fork's build. With no certificate the Mac app still
 * needs its ad-hoc signature, or codesign --verify fails and CI cannot
 * pack the installer.
 *
 * @param {Record<string, string | undefined>} env
 */
export function allowAdHocSignOnPullRequest(env) {
  const signing = Boolean(env.CSC_LINK?.trim()) || Boolean(env.CSC_NAME?.trim());
  if (!signing && env.CSC_FOR_PULL_REQUEST === undefined) env.CSC_FOR_PULL_REQUEST = 'true';
  return env;
}

/** @param {Record<string, string | undefined>} env */
export function builderConfig(env) {
  const given = (key) => Boolean(env[key]?.trim());
  const signing = given('CSC_LINK') || given('CSC_NAME');
  const notarizing = signing && given('APPLE_ID') && given('APPLE_APP_SPECIFIC_PASSWORD') && given('APPLE_TEAM_ID');
  const [owner, repo] = (env.GITHUB_REPOSITORY ?? '').split('/');
  const publish = owner && repo ? [{ provider: 'github', owner, repo, releaseType: 'draft' }] : undefined;
  return {
    appId: 'app.budget-calendar.desktop',
    productName: 'Budget Calendar',
    copyright: 'Budget Calendar',
    directories: { output: 'release', buildResources: 'build' },
    files: ['dist/**/*', 'dist-desktop/**/*', 'package.json', '!**/*.map'],
    // PGlite loads its WebAssembly and data files from its own folder: keep them as real files.
    asarUnpack: ['node_modules/@electric-sql/pglite/**/*'],
    // Read by desktop/main.ts: whether this build may update itself.
    extraMetadata: { budgetCalendar: { updates: { mac: signing, win: true } } },
    mac: {
      category: 'public.app-category.finance',
      // Apple Silicon and Intel Macs both (the zip is what Mac updates use).
      target: [
        { target: 'dmg', arch: ['arm64', 'x64'] },
        { target: 'zip', arch: ['arm64', 'x64'] },
      ],
      icon: 'build/icon.png',
      // The certificate given, with the hardened runtime Apple requires; else ad hoc ('-'), without it —
      // with an ad-hoc signature the hardened runtime refuses Electron's own frameworks.
      identity: signing ? undefined : '-',
      hardenedRuntime: signing,
      notarize: notarizing,
    },
    win: { target: ['nsis'], icon: 'build/icon.png' },
    nsis: { oneClick: false, perMachine: false, allowToChangeInstallationDirectory: true, shortcutName: 'Budget Calendar' },
    afterSign: verifyMacSignature,
    ...(publish && { publish }),
  };
}

export default builderConfig(allowAdHocSignOnPullRequest(dropEmptySigning(process.env)));
