import { apiRequest } from './http';

/** Settings › About: the app's version, its database, and where the data is (not in the demo). */
export interface AboutInfo {
  version: string;
  database: 'built-in' | 'postgres';
  demo: boolean;
  folder?: string;
}

export function getAbout(): Promise<AboutInfo> {
  return apiRequest('GET', 'about');
}

/** A short report to share when something goes wrong — no keys, names, amounts or bank text. */
export async function getDiagnostics(): Promise<string> {
  return (await apiRequest<{ report: string }>('GET', 'diagnostics')).report;
}

/** The installed desktop app: whether it opens when the user logs in (absent anywhere else). */
export interface DesktopInfo {
  desktop: boolean;
  openAtLogin?: boolean;
  /** The app can show notifications on this computer (the desktop app). */
  notifications?: boolean;
}

export function getDesktop(): Promise<DesktopInfo> {
  return apiRequest('GET', 'desktop');
}

export function setOpenAtLogin(openAtLogin: boolean): Promise<DesktopInfo> {
  return apiRequest('POST', 'desktop', { openAtLogin });
}
