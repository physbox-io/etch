import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  callLLM,
  listClaudeModels,
  listGeminiModels,
  extractJson,
  stripCodeFences,
  LLMError,
} from '../src/utils/llmClient';
import { ANTHROPIC_KEY, GEMINI_KEY, MAX_TOKENS_KEY } from '../src/utils/llmSettings';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('llmClient', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    localStorage.clear();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  describe('callLLM — Claude', () => {
    it('throws LLMError when the Anthropic API key is missing', async () => {
      await expect(callLLM('sys', 'hi', 'claude-sonnet-5')).rejects.toThrow(LLMError);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('uses the dev proxy first with standard Anthropic headers', async () => {
      localStorage.setItem(ANTHROPIC_KEY, 'sk-ant-test');
      localStorage.setItem(MAX_TOKENS_KEY, '8000');
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          stop_reason: 'end_turn',
          content: [
            { type: 'thinking', text: 'internal reasoning' },
            { type: 'text', text: 'First paragraph.' },
            { type: 'text', text: 'Second paragraph.' },
          ],
        })
      );

      const res = await callLLM('system prompt', 'draw a box', 'claude-sonnet-5');
      expect(res).toEqual({ text: 'First paragraph.\nSecond paragraph.', truncated: false });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe('/api/anthropic/v1/messages');
      const headers = init.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('sk-ant-test');
      expect(headers['anthropic-version']).toBe('2023-06-01');
      expect(headers['anthropic-dangerous-direct-browser-access']).toBeUndefined();
      expect(JSON.parse(init.body as string)).toMatchObject({
        model: 'claude-sonnet-5',
        max_tokens: 8000,
        system: 'system prompt',
      });
    });

    it('falls back to the direct Anthropic endpoint with browser-access header on 404', async () => {
      localStorage.setItem(ANTHROPIC_KEY, 'sk-ant-direct');
      fetchMock
        .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
        .mockResolvedValueOnce(
          jsonResponse({
            stop_reason: 'max_tokens',
            content: [{ type: 'text', text: 'Partial output' }],
          })
        );

      const res = await callLLM('sys', 'user', 'claude-opus-5');
      expect(res).toEqual({ text: 'Partial output', truncated: true });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [directUrl, directInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(directUrl).toBe('https://api.anthropic.com/v1/messages');
      const headers = directInit.headers as Record<string, string>;
      expect(headers['x-api-key']).toBe('sk-ant-direct');
      expect(headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    });

    it('falls back to direct endpoint when proxy fetch rejects with a network error', async () => {
      localStorage.setItem(ANTHROPIC_KEY, 'sk-ant-net');
      fetchMock
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(
          jsonResponse({
            stop_reason: 'end_turn',
            content: [{ type: 'text', text: 'Recovered' }],
          })
        );

      const res = await callLLM('sys', 'user', 'claude-haiku-4-5');
      expect(res.text).toBe('Recovered');
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('throws LLMError on refusal, API error payload, or unreadable JSON', async () => {
      localStorage.setItem(ANTHROPIC_KEY, 'sk-ant-err');

      fetchMock.mockResolvedValueOnce(jsonResponse({ stop_reason: 'refusal', content: [] }));
      await expect(callLLM('s', 'u', 'claude-sonnet-5')).rejects.toThrow(/declined/i);

      fetchMock.mockResolvedValueOnce(
        jsonResponse({ error: { message: 'Overloaded' } }, 529)
      );
      await expect(callLLM('s', 'u', 'claude-sonnet-5')).rejects.toThrow('Overloaded');

      fetchMock.mockResolvedValueOnce(new Response('<html>502</html>', { status: 502 }));
      await expect(callLLM('s', 'u', 'claude-sonnet-5')).rejects.toThrow(/unreadable response.*502/i);
    });
  });

  describe('callLLM — Gemini', () => {
    it('throws LLMError when the Gemini API key is missing', async () => {
      await expect(callLLM('sys', 'hi', 'gemini-3.6-flash')).rejects.toThrow(LLMError);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('sends x-goog-api-key header (not query string) and detects MAX_TOKENS truncation', async () => {
      localStorage.setItem(GEMINI_KEY, 'AIza-test-key');
      fetchMock
        .mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
        .mockResolvedValueOnce(
          jsonResponse({
            candidates: [
              {
                finishReason: 'MAX_TOKENS',
                content: {
                  parts: [{ text: 'Part 1' }, { thought: true }, { text: 'Part 2' }],
                },
              },
            ],
          })
        );

      const res = await callLLM('sys', 'draw gear', 'gemini-3.6-flash');
      expect(res).toEqual({ text: 'Part 1\nPart 2', truncated: true });

      expect(fetchMock).toHaveBeenCalledTimes(2);
      const [proxyUrl, proxyInit] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(proxyUrl).toBe('/api/gemini/v1beta/models/gemini-3.6-flash:generateContent');
      expect(proxyUrl).not.toContain('AIza-test-key');
      expect((proxyInit.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-test-key');

      const [directUrl, directInit] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(directUrl).toBe(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.6-flash:generateContent'
      );
      expect((directInit.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-test-key');
    });

    it('reports non-truncated STOP responses and surfaces block reasons on empty output', async () => {
      localStorage.setItem(GEMINI_KEY, 'AIza-key-2');
      fetchMock.mockResolvedValueOnce(
        jsonResponse({
          candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'Done' }] } }],
        })
      );
      expect(await callLLM('s', 'u', 'gemini-3.6-flash')).toEqual({
        text: 'Done',
        truncated: false,
      });

      fetchMock.mockResolvedValueOnce(
        jsonResponse({ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] })
      );
      await expect(callLLM('s', 'u', 'gemini-3.6-flash')).rejects.toThrow(/SAFETY/);
    });
  });

  describe('listClaudeModels & listGeminiModels', () => {
    it('returns empty array without fetching when no key is stored', async () => {
      expect(await listClaudeModels()).toEqual([]);
      expect(await listGeminiModels()).toEqual([]);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('lists Claude models with 404 proxy fallback and direct browser-access header', async () => {
      localStorage.setItem(ANTHROPIC_KEY, 'sk-ant-list');
      fetchMock
        .mockResolvedValueOnce(new Response('', { status: 404 }))
        .mockResolvedValueOnce(
          jsonResponse({
            data: [
              { id: 'claude-opus-5', display_name: 'Claude Opus 5' },
              { id: 'claude-sonnet-5' },
            ],
          })
        );

      const models = await listClaudeModels();
      expect(models).toEqual([
        { id: 'claude-opus-5', name: 'Claude Opus 5' },
        { id: 'claude-sonnet-5', name: 'claude-sonnet-5' },
      ]);
      const [directUrl, init] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(directUrl).toBe('https://api.anthropic.com/v1/models');
      expect((init.headers as Record<string, string>)['anthropic-dangerous-direct-browser-access']).toBe(
        'true'
      );
    });

    it('lists Gemini models with x-goog-api-key, 404 fallback, and generateContent filtering', async () => {
      localStorage.setItem(GEMINI_KEY, 'AIza-list');
      fetchMock
        .mockResolvedValueOnce(new Response('', { status: 404 }))
        .mockResolvedValueOnce(
          jsonResponse({
            models: [
              {
                name: 'models/gemini-3.6-flash',
                displayName: 'Gemini 3.6 Flash',
                supportedGenerationMethods: ['generateContent', 'countTokens'],
              },
              {
                name: 'models/text-embedding-004',
                displayName: 'Embedding',
                supportedGenerationMethods: ['embedContent'],
              },
            ],
          })
        );

      const models = await listGeminiModels();
      expect(models).toEqual([{ id: 'gemini-3.6-flash', name: 'Gemini 3.6 Flash' }]);
      const [directUrl, init] = fetchMock.mock.calls[1] as [string, RequestInit];
      expect(directUrl).toBe('https://generativelanguage.googleapis.com/v1beta/models');
      expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIza-list');
    });

    it('returns empty array on non-OK or network errors', async () => {
      localStorage.setItem(ANTHROPIC_KEY, 'sk-ant-fail');
      localStorage.setItem(GEMINI_KEY, 'AIza-fail');
      fetchMock.mockRejectedValueOnce(new Error('offline'));
      expect(await listClaudeModels()).toEqual([]);
      fetchMock.mockResolvedValueOnce(new Response('Unauthorized', { status: 401 }));
      expect(await listGeminiModels()).toEqual([]);
    });
  });

  describe('extractJson & stripCodeFences', () => {
    it('extracts JSON from a tagged markdown fence', () => {
      const reply = 'Here is your design:\n```json\n{"width": 100, "elements": []}\n```\nEnjoy!';
      expect(extractJson(reply)).toEqual({ width: 100, elements: [] });
    });

    it('skips malformed fenced blocks and parses the first valid JSON object', () => {
      const reply = '```\nnot json\n```\n```\n{"ok": true}\n```';
      expect(extractJson(reply)).toEqual({ ok: true });
    });

    it('falls back to outermost braces when no fence is present', () => {
      const reply = 'Sure, here you go: {"name": "Coaster", "size": 90} hope that helps.';
      expect(extractJson(reply)).toEqual({ name: 'Coaster', size: 90 });
    });

    it('returns null when no valid JSON object is found', () => {
      expect(extractJson('Just plain prose with no JSON.')).toBeNull();
      expect(extractJson('```json\n{broken: json}\n```')).toBeNull();
    });

    it('strips fenced code blocks from user-facing prose', () => {
      const reply = 'Created a 100mm coaster.\n```json\n{"x":1}\n```\nReady to cut.';
      expect(stripCodeFences(reply)).toBe('Created a 100mm coaster.\n\nReady to cut.');
    });
  });
});
