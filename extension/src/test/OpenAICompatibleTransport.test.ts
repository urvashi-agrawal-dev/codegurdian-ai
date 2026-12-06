import { describe, it, expect, vi } from 'vitest';
import { OpenAICompatibleTransport } from '../ai/OpenAICompatibleTransport';
import { AIServiceError, AITransportConfig } from '../ai/types';
import { parseRetryAfter, redactSecrets } from '../ai/httpErrors';

const config: AITransportConfig = {
    apiKey: 'gsk_supersecretkey1234567890',
    baseUrl: 'https://api.example.com/v1/',
    model: 'test-model',
    timeoutMs: 1000
};

function response(status: number, body: unknown, headers: Record<string, string> = {}) {
    return {
        ok: status >= 200 && status < 300,
        status,
        headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
        text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
    };
}

const okBody = { model: 'test-model-001', choices: [{ message: { content: '{"ok":true}' }, finish_reason: 'stop' }] };

async function expectError(promise: Promise<unknown>): Promise<AIServiceError> {
    try {
        await promise;
    } catch (error) {
        expect(error).toBeInstanceOf(AIServiceError);
        return error as AIServiceError;
    }
    throw new Error('expected an error');
}

describe('OpenAICompatibleTransport', () => {
    it('sends a chat completion request with auth header, model, messages and JSON mode', async () => {
        const fetchImpl = vi.fn(async () => response(200, okBody));
        const transport = new OpenAICompatibleTransport({ fetchImpl });

        const result = await transport.complete({ system: 'sys', user: 'hello', json: true, maxTokens: 123 }, config);

        expect(result).toEqual({ text: '{"ok":true}', model: 'test-model-001', truncated: false });
        const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, any];
        expect(url).toBe('https://api.example.com/v1/chat/completions');
        expect(init.headers.Authorization).toBe(`Bearer ${config.apiKey}`);
        const body = JSON.parse(init.body);
        expect(body.model).toBe('test-model');
        expect(body.messages).toEqual([{ role: 'system', content: 'sys' }, { role: 'user', content: 'hello' }]);
        expect(body.response_format).toEqual({ type: 'json_object' });
        expect(body.max_tokens).toBe(123);
    });

    it('uses max_completion_tokens when configured (newer OpenAI models)', async () => {
        const fetchImpl = vi.fn(async () => response(200, okBody));
        await new OpenAICompatibleTransport({ fetchImpl, tokenParam: 'max_completion_tokens' })
            .complete({ system: 's', user: 'u', maxTokens: 50 }, config);
        const body = JSON.parse((fetchImpl.mock.calls[0] as any)[1].body);
        expect(body.max_completion_tokens).toBe(50);
        expect(body.max_tokens).toBeUndefined();
    });

    it('omits the Authorization header when there is no key (e.g. Ollama)', async () => {
        const fetchImpl = vi.fn(async () => response(200, okBody));
        await new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u' }, { ...config, apiKey: undefined });
        expect((fetchImpl.mock.calls[0] as any)[1].headers.Authorization).toBeUndefined();
    });

    it('flags truncated responses', async () => {
        const fetchImpl = vi.fn(async () => response(200, { choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] }));
        const result = await new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u' }, config);
        expect(result.truncated).toBe(true);
    });

    it('maps 401 to AUTHENTICATION without leaking the key', async () => {
        const fetchImpl = vi.fn(async () => response(401, { error: { message: `Invalid API key ${config.apiKey}` } }));
        const error = await expectError(new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u' }, config));
        expect(error.code).toBe('AUTHENTICATION');
        expect(error.message).not.toContain(config.apiKey);
        expect(error.retryable).toBe(false);
    });

    it('maps 429 to RATE_LIMIT with Retry-After', async () => {
        const fetchImpl = vi.fn(async () => response(429, { error: { message: 'slow down' } }, { 'retry-after': '3' }));
        const error = await expectError(new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u' }, config));
        expect(error.code).toBe('RATE_LIMIT');
        expect(error.retryAfterMs).toBe(3000);
        expect(error.retryable).toBe(true);
    });

    it('maps 5xx to SERVER and 404 to BAD_REQUEST', async () => {
        const t500 = new OpenAICompatibleTransport({ fetchImpl: vi.fn(async () => response(503, 'unavailable')) });
        expect((await expectError(t500.complete({ system: 's', user: 'u' }, config))).code).toBe('SERVER');
        const t404 = new OpenAICompatibleTransport({ fetchImpl: vi.fn(async () => response(404, { error: { message: 'model not found' } })) });
        const e404 = await expectError(t404.complete({ system: 's', user: 'u' }, config));
        expect(e404.code).toBe('BAD_REQUEST');
        expect(e404.message).toContain('model not found');
    });

    it('reports a TIMEOUT when the provider does not answer in time', async () => {
        const fetchImpl = vi.fn((_url: string, init: any) => new Promise<any>((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }));
        const error = await expectError(new OpenAICompatibleTransport({ fetchImpl })
            .complete({ system: 's', user: 'u' }, { ...config, timeoutMs: 20 }));
        expect(error.code).toBe('TIMEOUT');
    });

    it('reports CANCELLED when the caller aborts', async () => {
        const controller = new AbortController();
        const fetchImpl = vi.fn((_url: string, init: any) => new Promise<any>((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }));
        const promise = new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u', signal: controller.signal }, config);
        controller.abort();
        expect((await expectError(promise)).code).toBe('CANCELLED');
    });

    it('reports NETWORK errors when the host is unreachable', async () => {
        const fetchImpl = vi.fn(async () => { throw new TypeError('fetch failed: ENOTFOUND'); });
        const error = await expectError(new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u' }, config));
        expect(error.code).toBe('NETWORK');
        expect(error.message).toContain('api.example.com');
    });

    it('rejects empty or non-JSON bodies as INVALID_RESPONSE', async () => {
        const empty = new OpenAICompatibleTransport({ fetchImpl: vi.fn(async () => response(200, { choices: [{ message: { content: '' } }] })) });
        expect((await expectError(empty.complete({ system: 's', user: 'u' }, config))).code).toBe('INVALID_RESPONSE');
        const html = new OpenAICompatibleTransport({ fetchImpl: vi.fn(async () => response(200, '<html>proxy</html>')) });
        expect((await expectError(html.complete({ system: 's', user: 'u' }, config))).code).toBe('INVALID_RESPONSE');
    });

    it('retries once without JSON mode when the server rejects response_format', async () => {
        const fetchImpl = vi.fn()
            .mockResolvedValueOnce(response(400, { error: { message: "'response_format' is not supported" } }))
            .mockResolvedValueOnce(response(200, okBody));
        const result = await new OpenAICompatibleTransport({ fetchImpl }).complete({ system: 's', user: 'u', json: true }, config);
        expect(result.text).toBe('{"ok":true}');
        expect(JSON.parse(fetchImpl.mock.calls[1][1].body).response_format).toBeUndefined();
    });

    it('requires a base URL and model', async () => {
        const transport = new OpenAICompatibleTransport({ fetchImpl: vi.fn() });
        expect((await expectError(transport.complete({ system: 's', user: 'u' }, { ...config, baseUrl: '' }))).code).toBe('BAD_REQUEST');
        expect((await expectError(transport.complete({ system: 's', user: 'u' }, { ...config, model: '' }))).code).toBe('BAD_REQUEST');
    });
});

describe('http helpers', () => {
    it('parses Retry-After seconds and dates', () => {
        expect(parseRetryAfter('2')).toBe(2000);
        expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6000);
        expect(parseRetryAfter(null)).toBeUndefined();
    });

    it('redacts keys from text', () => {
        expect(redactSecrets('key=abcdef123456 used', ['abcdef123456'])).toBe('key=*** used');
        expect(redactSecrets('Bearer sk-proj-ABCDEFGHIJKLMNOPQRST')).toBe('Bearer ***');
    });
});
