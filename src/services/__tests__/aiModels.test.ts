import { describe, expect, test } from 'vitest';
import { isClaudeModelId, MODEL_ID_PATTERN, modelDisplayName, sortModelIds } from '../aiModels';

describe('Claude model ids', () => {
  test('named the way people say them', () => {
    expect(modelDisplayName('anthropic.claude-opus-5-5')).toBe('Claude Opus 5.5');
    expect(modelDisplayName('anthropic.claude-opus-5')).toBe('Claude Opus 5');
    expect(modelDisplayName('anthropic.claude-haiku-4-5')).toBe('Claude Haiku 4.5');
    expect(modelDisplayName('us.anthropic.claude-sonnet-5')).toBe('Claude Sonnet 5');
    expect(modelDisplayName('anthropic.claude-haiku-4-5-20251001-v1:0')).toBe('Claude Haiku 4.5');
    expect(modelDisplayName('meta.llama-9')).toBe('meta.llama-9'); // unknown: shown as-is
  });

  test('only Claude models are offered', () => {
    expect(isClaudeModelId('anthropic.claude-fable-5')).toBe(true);
    expect(isClaudeModelId('amazon.titan-text')).toBe(false);
    expect(isClaudeModelId('anthropic.claude')).toBe(false);
  });

  test('newest first; within a version Opus, Sonnet, Haiku, then the rest', () => {
    expect(
      sortModelIds(['anthropic.claude-haiku-4-5', 'anthropic.claude-opus-4-8', 'anthropic.claude-fable-5', 'anthropic.claude-sonnet-5', 'anthropic.claude-opus-5-5', 'anthropic.claude-opus-5']),
    ).toEqual(['anthropic.claude-opus-5-5', 'anthropic.claude-opus-5', 'anthropic.claude-sonnet-5', 'anthropic.claude-fable-5', 'anthropic.claude-opus-4-8', 'anthropic.claude-haiku-4-5']);
  });

  test('a saved choice must look like a model id (nothing else reaches Bedrock)', () => {
    expect(MODEL_ID_PATTERN.test('anthropic.claude-opus-5-5')).toBe(true);
    expect(MODEL_ID_PATTERN.test('anthropic.claude-haiku-4-5-20251001-v1:0')).toBe(true);
    for (const bad of ['', 'Opus', 'anthropic.claude opus', '../etc', 'a'.repeat(200)]) expect(MODEL_ID_PATTERN.test(bad)).toBe(false);
  });
});
