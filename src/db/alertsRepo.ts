import type { AlertRunOutcome, AlertStatus, GmailStatus, UnsavedAlertSettings } from '../types';
import { apiRequest } from './http';
import { notifySettingsChanged } from './changeBus';

/**
 * Email alerts. The server holds the Gmail grant and sends the mail; the
 * browser only reads status, starts the Google sign-in and asks for a test.
 */

export function getAlertStatus(): Promise<AlertStatus> {
  return apiRequest('GET', 'alerts/status');
}

/**
 * Sends a test email now, on explicit user action — from the unsaved settings when given (nothing is saved).
 * Settings readers are told: whether it went out decides the "couldn't be sent" notice (useAttention).
 */
export async function sendTestAlert(unsaved?: UnsavedAlertSettings): Promise<AlertRunOutcome> {
  const outcome = await apiRequest<AlertRunOutcome>('POST', 'alerts/test', unsaved ?? {});
  notifySettingsChanged();
  return outcome;
}

/** Sends from this Gmail address with a Google app password from now on (stored on the server, never returned). */
export async function saveGmailAppPassword(address: string, appPassword: string): Promise<{ gmail: GmailStatus }> {
  const result = await apiRequest<{ gmail: GmailStatus }>('POST', 'alerts/gmail/app-password', { address, appPassword });
  notifySettingsChanged();
  return result;
}

/** Sends one saved budget's email now, on explicit user action (not remembered as sent). */
export function sendBudgetTestEmail(budgetId: string): Promise<AlertRunOutcome> {
  return apiRequest('POST', 'alerts/budget-test', { budgetId });
}

/** Google's consent-screen URL; the browser navigates there. `demo`: come back in demo mode. */
export async function startGmailConnect(options: { demo: boolean }): Promise<string> {
  return (await apiRequest<{ url: string }>('POST', 'alerts/gmail/start', options)).url;
}

export async function disconnectGmail(): Promise<void> {
  await apiRequest('POST', 'alerts/gmail/disconnect');
  notifySettingsChanged();
}
