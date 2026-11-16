import type { ChatConfig, ChatConversation, ChatConversationSummary } from '../types';
import { apiRequest } from './http';

/**
 * The finance chat. Conversations live in Postgres; the model is called on
 * the server, and only when a question is asked — reading never calls it.
 */

export async function listChats(): Promise<ChatConversationSummary[]> {
  return (await apiRequest<{ conversations: ChatConversationSummary[] }>('GET', 'ai/chat')).conversations;
}

export function createChat(): Promise<ChatConversation> {
  return apiRequest('POST', 'ai/chat');
}

export function getChat(id: number): Promise<ChatConversation> {
  return apiRequest('GET', `ai/chat/${id}`);
}

/** Adds the question; the reply is worked on in the background (poll `getChat` while it is 'running'). */
export function askChat(id: number, text: string): Promise<ChatConversation> {
  return apiRequest('POST', `ai/chat/${id}/messages`, { text });
}

export async function deleteChat(id: number): Promise<void> {
  await apiRequest('DELETE', `ai/chat/${id}`);
}

/** The app's built-in instructions and the user's system prompt. */
export function getChatConfig(): Promise<ChatConfig> {
  return apiRequest('GET', 'ai/chat/config');
}

/** Three questions for an empty chat, from the user's own data (worked out by the app, never the model). */
export async function getChatSuggestions(): Promise<string[]> {
  return (await apiRequest<{ questions: string[] }>('GET', 'ai/chat/suggestions')).questions;
}
