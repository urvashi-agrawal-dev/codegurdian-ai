import { describe, it, expect, beforeEach } from 'vitest';
import { AIConfiguration } from '../services/AIConfiguration';
import { PROVIDERS } from '../ai/providers';
import { __resetConfig, __setConfig } from './mocks/vscode';

class MemorySecrets {
    readonly data = new Map<string, string>();
    async get(key: string) { return this.data.get(key); }
    async store(key: string, value: string) { this.data.set(key, value); }
    async delete(key: string) { this.data.delete(key); }
    onDidChange = () => ({ dispose() {} });
}

describe('AIConfiguration (API key handling)', () => {
    beforeEach(() => __resetConfig());

    it('prefers VS Code secret storage over environment variables', async () => {
        const secrets = new MemorySecrets();
        const config = new AIConfiguration(secrets as any, { GROQ_API_KEY: 'from-env-key' });
        expect(await config.getApiKey(PROVIDERS.groq)).toBe('from-env-key');
        expect(await config.describeKeySource(PROVIDERS.groq)).toBe('environment variable GROQ_API_KEY');

        await secrets.store('codeguardian.ai.apiKey.groq', 'from-secret-storage');
        expect(await config.getApiKey(PROVIDERS.groq)).toBe('from-secret-storage');
        expect(await config.describeKeySource(PROVIDERS.groq)).toBe('VS Code secret storage');
    });

    it('never reveals the key in the description and reports missing keys', async () => {
        const config = new AIConfiguration(new MemorySecrets() as any, {});
        expect(await config.getApiKey(PROVIDERS.openai)).toBeUndefined();
        expect(await config.describeKeySource(PROVIDERS.openai)).toBe('not set');
        expect(await config.describeKeySource(PROVIDERS.ollama)).toBe('not required');
    });

    it('reads provider and model from settings (no apiKey setting exists)', () => {
        __setConfig('codeguardian.ai.provider', 'gemini');
        __setConfig('codeguardian.ai.model', 'gemini-x');
        const config = new AIConfiguration(new MemorySecrets() as any, {});
        expect(config.getSettings()).toMatchObject({ provider: 'gemini', model: 'gemini-x', timeoutSeconds: 60 });
        expect(config.getPreset().id).toBe('gemini');
    });
});
