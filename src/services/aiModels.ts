import type { AiPromptId, AiPromptInfo, AiPromptTexts, AiProviderName } from '../types';

/**
 * Model ids and the names people know them by. Claude as Amazon Bedrock lists
 * it ("anthropic.claude-opus-5-5", sometimes with a region prefix like "us.")
 * and as the Anthropic API does ("claude-opus-5-5"); OpenAI's chat models
 * ("gpt-5", "o3"). Pure: shared by the server (the model list) and the
 * Settings picker.
 */

const FAMILIES = ['opus', 'sonnet', 'haiku', 'fable'];
const MODEL_ID = /^(?:(?:[a-z]{2,6}\.)?anthropic\.)?claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?(?:-v\d+(?::\d+)?)?$/;
/**
 * OpenAI's chat models this app can call through Chat Completions with tools —
 * not its image, audio, embedding, moderation or search ones, nor the ones
 * served only elsewhere: "-pro" (Responses API), "-instruct" (Completions),
 * "chat-latest" (no function calling), o1-mini / o1-preview (no tools).
 */
const OPENAI_CHAT = /^(?:gpt-\d|o\d)(?![\w.-]*(?:audio|realtime|image|transcribe|tts|search|embedding|moderation|codex|instruct|chat-latest|-pro(?:$|-)))[\w.-]*$/;
const OPENAI_NO_TOOLS = /^o1-(?:mini|preview)/;

/** The longest chat system prompt the user can save (about 2,500 words). */
export const MAX_CHAT_INSTRUCTIONS = 16_000;

/** Every editable prompt, in the order Settings shows them (a Record, so a new AiPromptId can't be left out). */
const PROMPT_ORDER: Record<AiPromptId, number> = { categorize: 0, insights: 1, weekly: 2, receipt: 3 };
export const AI_PROMPT_IDS = (Object.keys(PROMPT_ORDER) as AiPromptId[]).sort((a, b) => PROMPT_ORDER[a] - PROMPT_ORDER[b]);
/** How long a user's version of a prompt may be. */
export const MAX_AI_PROMPT = 16_000;

/**
 * What to store of the prompts on screen: only real edits. Blank, or the
 * built-in text itself, is left out, so the built-in prompt applies (and any
 * later improvement to it reaches this user too). Undefined when nothing is edited.
 */
export function editedPrompts(texts: AiPromptTexts, prompts: AiPromptInfo[]): AiPromptTexts | undefined {
  const kept = Object.fromEntries(
    AI_PROMPT_IDS.flatMap((id) => {
      const text = texts[id]?.trim();
      const builtIn = prompts.find((prompt) => prompt.id === id)?.builtIn.trim();
      return text && text !== builtIn ? [[id, texts[id]!]] : [];
    }),
  ) as AiPromptTexts;
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** The longest single chat message. */
export const MAX_CHAT_MESSAGE = 8_000;

/** A model id the app will accept as a choice (anything else is refused before it reaches a service). OpenAI has two-character ones ("o3"). */
export const MODEL_ID_PATTERN = /^[a-z0-9][a-z0-9.:-]{1,127}$/;

/** An AWS region ("us-east-1"): what Bedrock's address is built from, so nothing else may stand in for it. */
export const AWS_REGION_PATTERN = /^[a-z]{2}(?:-[a-z]+)+-\d$/;

/** Is this a Claude model (the kind the app's prompts are written for)? */
export function isClaudeModelId(id: string): boolean {
  return MODEL_ID.test(id);
}

/** Is this one of OpenAI's chat models? */
export function isOpenAiChatModelId(id: string): boolean {
  return OPENAI_CHAT.test(id) && !OPENAI_NO_TOOLS.test(id);
}

/**
 * The id `provider` knows a chosen model by, or null when it has no such
 * model: Claude is "anthropic.claude-…" on Bedrock and "claude-…" on the
 * Anthropic API; OpenAI has no Claude, and Claude services no GPT.
 */
export function modelForProvider(id: string, provider: AiProviderName): string | null {
  if (provider === 'openai') return isOpenAiChatModelId(id) ? id : null;
  if (!isClaudeModelId(id)) return null;
  const bare = id.slice(id.indexOf('claude-'));
  // Bedrock's version suffix ("-v1:0") means nothing to the Anthropic API.
  return provider === 'anthropic' ? bare.replace(/-v\d+(?::\d+)?$/, '') : id.includes('anthropic.') ? id : `anthropic.${bare}`;
}

/** "anthropic.claude-opus-5-5" → "Claude Opus 5.5", "gpt-5.1" → "GPT-5.1"; an id it does not recognise is shown as-is. */
export function modelDisplayName(id: string): string {
  if (/^gpt-/.test(id)) return `GPT-${id.slice(4)}`;
  const match = MODEL_ID.exec(id);
  if (!match) return id;
  const [, family, major, minor] = match;
  return `Claude ${family![0]!.toUpperCase()}${family!.slice(1)} ${major}${minor ? `.${minor}` : ''}`;
}

const version = (id: string): number => {
  const match = MODEL_ID.exec(id);
  return match ? Number(match[2]) + Number(match[3] ?? 0) / 100 : -1;
};
const familyRank = (id: string): number => {
  const family = MODEL_ID.exec(id)?.[1] ?? '';
  const rank = FAMILIES.indexOf(family);
  return rank === -1 ? FAMILIES.length : rank;
};

/** Newest first; within a version, Opus, Sonnet, Haiku, then the rest. */
export function sortModelIds(ids: string[]): string[] {
  return [...ids].sort((a, b) => version(b) - version(a) || familyRank(a) - familyRank(b) || a.localeCompare(b));
}
