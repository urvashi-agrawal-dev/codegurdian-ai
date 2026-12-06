import { describe, it, expect, vi } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { AnthropicTransport, mapAnthropicError } from '../ai/AnthropicTransport';
import { AITransportConfig } from '../ai/types';

const config: AITransportConfig = { apiKey: 'sk-ant-test-key-1234567890', baseUrl: '', model: 'claude-opus-5-5', timeoutMs: 30000 };

function fakeClient(create: (...args: any[]) => Promise<any>) {
    return { beta: { messages: { create: vi.fn(create) } } } as unknown as Anthropic;
}

describe('AnthropicTransport', () => {
    it('sends system + user prompt and joins text blocks', async () => {
        const client = fakeClient(async () => ({
            model: 'claude-opus-5-5', stop_reason: 'end_turn',
            content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"a":' }, { type: 'text', text: '1}' }]
        }));
        const result = await new AnthropicTransport(() => client).complete({ system: 'sys', user: 'hi', maxTokens: 100 }, config);
        expect(result).toEqual({ text: '{"a":1}', model: 'claude-opus-5-5', truncated: false });
        const params = (client.beta.messages.create as any).mock.calls[0][0];
        expect(params).toMatchObject({ model: 'claude-opus-5-5', max_tokens: 100, system: 'sys', fallbacks: 'default' });
        expect(params.messages).toEqual([{ role: 'user', content: 'hi' }]);
    });

    it('maps refusals and empty responses to typed errors', async () => {
        const refused = fakeClient(async () => ({ model: 'm', stop_reason: 'refusal', content: [] }));
        await expect(new AnthropicTransport(() => refused).complete({ system: 's', user: 'u' }, config)).rejects.toMatchObject({ code: 'REFUSED' });
        const empty = fakeClient(async () => ({ model: 'm', stop_reason: 'end_turn', content: [] }));
        await expect(new AnthropicTransport(() => empty).complete({ system: 's', user: 'u' }, config)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });

    it('maps SDK errors to AIServiceError codes', () => {
        const headers = new Headers({ 'retry-after': '4' });
        expect(mapAnthropicError(new Anthropic.RateLimitError(429, {}, 'rate limited', headers), config))
            .toMatchObject({ code: 'RATE_LIMIT', retryAfterMs: 4000 });
        expect(mapAnthropicError(new Anthropic.AuthenticationError(401, {}, 'invalid x-api-key', new Headers()), config).code).toBe('AUTHENTICATION');
        expect(mapAnthropicError(new Anthropic.InternalServerError(529, {}, 'overloaded', new Headers()), config).code).toBe('SERVER');
        expect(mapAnthropicError(new Anthropic.APIConnectionTimeoutError(), config).code).toBe('TIMEOUT');
        expect(mapAnthropicError(new Anthropic.APIConnectionError({ message: 'down' }), config).code).toBe('NETWORK');
        expect(mapAnthropicError(new Anthropic.APIUserAbortError(), config).code).toBe('CANCELLED');
    });
});
