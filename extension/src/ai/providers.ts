/**
 * Provider presets. Every preset except `anthropic` speaks the OpenAI
 * "chat completions" protocol, so switching provider is just a settings change.
 */
export type ProviderId = 'groq' | 'openai' | 'gemini' | 'openrouter' | 'anthropic' | 'ollama' | 'custom';

export interface ProviderPreset {
    id: ProviderId;
    label: string;
    protocol: 'openai' | 'anthropic';
    baseUrl: string;
    defaultModel: string;
    /** Environment variables checked (in order) when no key is in VS Code secret storage. */
    envVars: string[];
    requiresKey: boolean;
    keyUrl?: string;
}

export const PROVIDERS: Record<ProviderId, ProviderPreset> = {
    groq: {
        id: 'groq',
        label: 'Groq (free tier available)',
        protocol: 'openai',
        baseUrl: 'https://api.groq.com/openai/v1',
        defaultModel: 'llama-3.3-70b-versatile',
        envVars: ['CODEGUARDIAN_API_KEY', 'GROQ_API_KEY'],
        requiresKey: true,
        keyUrl: 'https://console.groq.com/keys'
    },
    openai: {
        id: 'openai',
        label: 'OpenAI',
        protocol: 'openai',
        baseUrl: 'https://api.openai.com/v1',
        defaultModel: 'gpt-5.4-mini',
        envVars: ['CODEGUARDIAN_API_KEY', 'OPENAI_API_KEY'],
        requiresKey: true,
        keyUrl: 'https://platform.openai.com/api-keys'
    },
    gemini: {
        id: 'gemini',
        label: 'Google Gemini (free tier available)',
        protocol: 'openai',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        defaultModel: 'gemini-2.5-flash',
        envVars: ['CODEGUARDIAN_API_KEY', 'GEMINI_API_KEY'],
        requiresKey: true,
        keyUrl: 'https://aistudio.google.com/apikey'
    },
    openrouter: {
        id: 'openrouter',
        label: 'OpenRouter',
        protocol: 'openai',
        baseUrl: 'https://openrouter.ai/api/v1',
        defaultModel: 'openai/gpt-oss-120b',
        envVars: ['CODEGUARDIAN_API_KEY', 'OPENROUTER_API_KEY'],
        requiresKey: true,
        keyUrl: 'https://openrouter.ai/keys'
    },
    anthropic: {
        id: 'anthropic',
        label: 'Anthropic Claude',
        protocol: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        defaultModel: 'claude-opus-5-5',
        envVars: ['CODEGUARDIAN_API_KEY', 'ANTHROPIC_API_KEY'],
        requiresKey: true,
        keyUrl: 'https://platform.claude.com/settings/keys'
    },
    ollama: {
        id: 'ollama',
        label: 'Ollama (local, no key)',
        protocol: 'openai',
        baseUrl: 'http://localhost:11434/v1',
        defaultModel: 'qwen2.5-coder:7b',
        envVars: ['CODEGUARDIAN_API_KEY'],
        requiresKey: false
    },
    custom: {
        id: 'custom',
        label: 'Custom OpenAI-compatible endpoint',
        protocol: 'openai',
        baseUrl: '',
        defaultModel: '',
        envVars: ['CODEGUARDIAN_API_KEY'],
        requiresKey: false
    }
};

export function getProviderPreset(id: string | undefined): ProviderPreset {
    if (id && Object.prototype.hasOwnProperty.call(PROVIDERS, id)) {
        return PROVIDERS[id as ProviderId];
    }
    return PROVIDERS.groq;
}

/** Look up an API key in the given environment using the preset's variable names. */
export function apiKeyFromEnv(preset: ProviderPreset, env: Record<string, string | undefined>): string | undefined {
    for (const name of preset.envVars) {
        const value = env[name]?.trim();
        if (value) {
            return value;
        }
    }
    return undefined;
}
