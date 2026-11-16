import type { AlertRunOutcome, AlertStatus, GmailStatus, UnsavedAlertSettings } from '../types';
import { apiRequest } from './http';

/**
 * Email alerts. The server holds the Gmail grant and sends the mail; the
 * browser only reads status, starts the Google sign-in and asks for a test.
 */

export function getAlertStatus(): Promise<AlertStatus> {
  return apiRequest('GET', 'alerts/status');
}

/** Sends a test email now, on explicit user action — from the unsaved settings when given (nothing is saved). */
export function sendTestAlert(unsaved?: UnsavedAlertSettings): Promise<AlertRunOutcome> {
  return apiRequest('POST', 'alerts/test', unsaved ?? {});
}

/** Sends from this Gmail address with a Google app password from now on (stored on the server, never returned). */
export function saveGmailAppPassword(address: string, appPassword: string): Promise<{ gmail: GmailStatus }> {
  return apiRequest('POST', 'alerts/gmail/app-password', { address, appPassword });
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
}
