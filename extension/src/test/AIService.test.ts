import { describe, it, expect, vi } from 'vitest';
import { AIService } from '../ai/AIService';
import { AIServiceError } from '../ai/types';
import { apiKeyFromEnv, getProviderPreset, PROVIDERS } from '../ai/providers';
import { FakeTransport, StaticConfig } from './helpers/fakes';

const noSleep = vi.fn(async () => undefined);

describe('AIService', () => {
    it('fails with MISSING_API_KEY and setup instructions when no key is configured', async () => {
        const service = new AIService(new StaticConfig({ provider: 'groq' }, null), { transportFactory: () => new FakeTransport() });
        await expect(service.complete({ system: 's', user: 'u' })).rejects.toMatchObject({
            code: 'MISSING_API_KEY',
            message: expect.stringContaining('CodeGuardian: Set AI API Key')
        });
    });

    it('does not require a key for local Ollama', async () => {
        const transport = new FakeTransport().reply('hi');
        const service = new AIService(new StaticConfig({ provider: 'ollama' }, null), { transportFactory: () => transport });
        await expect(service.complete({ system: 's', user: 'u' })).resolves.toMatchObject({ text: 'hi' });
        expect(transport.requests[0].config.baseUrl).toBe('http://localhost:11434/v1');
    });

    it('uses provider defaults unless model/baseUrl are overridden', async () => {
        const transport = new FakeTransport().reply('a').reply('b');
        const config = new StaticConfig({ provider: 'gemini' });
        const service = new AIService(config, { transportFactory: () => transport });
        await service.complete({ system: 's', user: 'u' });
        expect(transport.requests[0].config.model).toBe(PROVIDERS.gemini.defaultModel);
        expect(transport.requests[0].config.baseUrl).toBe(PROVIDERS.gemini.baseUrl);

        config.settings = { provider: 'gemini', model: ' custom-model ', baseUrl: 'https://proxy.local/v1', timeoutSeconds: 1 };
        await service.complete({ system: 's', user: 'u' });
        expect(transport.requests[1].config).toMatchObject({ model: 'custom-model', baseUrl: 'https://proxy.local/v1', timeoutMs: 5000 });
    });

    it('retries rate limits and server errors with backoff, then succeeds', async () => {
        const transport = new FakeTransport()
            .fail(new AIServiceError('RATE_LIMIT', 'slow', { status: 429, retryAfterMs: 1500 }))
            .fail(new AIServiceError('SERVER', 'down', { status: 503 }))
            .reply('ok');
        const sleep = vi.fn(async () => undefined);
        const service = new AIService(new StaticConfig({ provider: 'groq', maxRetries: 2 }), { transportFactory: () => transport, sleep });
        await expect(service.complete({ system: 's', user: 'u' })).resolves.toMatchObject({ text: 'ok' });
        expect(sleep).toHaveBeenNthCalledWith(1, 1500);
        expect(sleep).toHaveBeenNthCalledWith(2, 2000);
    });

    it('gives up after maxRetries and surfaces the last error', async () => {
        const transport = new FakeTransport()
            .fail(new AIServiceError('RATE_LIMIT', 'slow 1', { status: 429 }))
            .fail(new AIServiceError('RATE_LIMIT', 'slow 2', { status: 429 }));
        const service = new AIService(new StaticConfig({ provider: 'groq', maxRetries: 1 }), { transportFactory: () => transport, sleep: noSleep });
        await expect(service.complete({ system: 's', user: 'u' })).rejects.toMatchObject({ code: 'RATE_LIMIT', message: 'slow 2' });
        expect(transport.requests).toHaveLength(2);
    });

    it('does not retry authentication errors', async () => {
        const transport = new FakeTransport().fail(new AIServiceError('AUTHENTICATION', 'bad key', { status: 401 }));
        const service = new AIService(new StaticConfig(), { transportFactory: () => transport, sleep: noSleep });
        await expect(service.complete({ system: 's', user: 'u' })).rejects.toMatchObject({ code: 'AUTHENTICATION' });
        expect(transport.requests).toHaveLength(1);
    });

    it('lets transports that retry themselves (Anthropic SDK) handle retries', async () => {
        const transport = new FakeTransport(true).fail(new AIServiceError('RATE_LIMIT', 'slow', { status: 429 }));
        const service = new AIService(new StaticConfig({ provider: 'anthropic' }), { transportFactory: () => transport, sleep: noSleep });
        await expect(service.complete({ system: 's', user: 'u' })).rejects.toMatchObject({ code: 'RATE_LIMIT' });
        expect(transport.requests).toHaveLength(1);
    });

    it('wraps unexpected errors as AIServiceError', async () => {
        const transport = new FakeTransport().fail(new Error('boom'));
        const service = new AIService(new StaticConfig({ provider: 'groq', maxRetries: 0 }), { transportFactory: () => transport });
        const error = await service.complete({ system: 's', user: 'u' }).catch(e => e);
        expect(error).toBeInstanceOf(AIServiceError);
        expect(error.message).toBe('boom');
    });
});

describe('providers', () => {
    it('falls back to Groq for unknown provider ids', () => {
        expect(getProviderPreset('nope').id).toBe('groq');
        expect(getProviderPreset(undefined).id).toBe('groq');
    });

    it('reads keys from CODEGUARDIAN_API_KEY first, then the provider variable', () => {
        expect(apiKeyFromEnv(PROVIDERS.openai, { OPENAI_API_KEY: 'sk-1' })).toBe('sk-1');
        expect(apiKeyFromEnv(PROVIDERS.openai, { OPENAI_API_KEY: 'sk-1', CODEGUARDIAN_API_KEY: 'cg' })).toBe('cg');
        expect(apiKeyFromEnv(PROVIDERS.openai, { GROQ_API_KEY: 'g' })).toBeUndefined();
        expect(apiKeyFromEnv(PROVIDERS.openai, { OPENAI_API_KEY: '   ' })).toBeUndefined();
    });
});
