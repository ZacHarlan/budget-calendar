/** Types for electron-builder.config.mjs (tests/desktop/builderConfig.test.ts). */
export interface BuilderConfig {
  appId: string;
  extraMetadata: { budgetCalendar: { updates: { mac: boolean; win: boolean } } };
  mac: { target: { target: string; arch: string[] }[]; identity: string | null | undefined; hardenedRuntime: boolean; notarize: boolean };
  win: { target: string[] };
  asarUnpack: string[];
  publish?: { provider: 'github'; owner: string; repo: string; releaseType: 'draft' }[];
  afterSign: typeof verifyMacSignature;
}
export function builderConfig(env: Record<string, string | undefined>): BuilderConfig;
/** Removes signing settings that are set but empty (in place) and returns the same object. */
export function dropEmptySigning<T extends Record<string, string | undefined>>(env: T): T;
/** Lets a pull-request build with no certificate still ad-hoc sign the Mac app. */
export function allowAdHocSignOnPullRequest<T extends Record<string, string | undefined>>(env: T): T;
export function verifyMacSignature(
  context: { electronPlatformName: string; appOutDir: string; packager: { appInfo: { productFilename: string } } },
  run?: (command: string, args: string[], options: object) => unknown,
): void;
declare const config: BuilderConfig;
export default config;
