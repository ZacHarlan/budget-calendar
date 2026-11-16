import type { AppSettings } from '../types';
import { rpc } from './http';
import { notifySettingsChanged } from './changeBus';

export async function getSettings(): Promise<AppSettings> {
  return rpc('getSettings');
}

export async function saveSettings(settings: AppSettings): Promise<void> {
  await rpc('saveSettings', settings);
  notifySettingsChanged();
}
