import { AICompletionRequest, AICompletionResponse, AIServiceError, AITransport, AITransportConfig } from './types';
import { getProviderPreset, ProviderPreset } from './providers';
import { OpenAICompatibleTransport } from './OpenAICompatibleTransport';
import { AnthropicTransport } from './AnthropicTransport';

export interface AISettings {
    provider: string;
    model?: string;
    baseUrl?: string;
    timeoutSeconds?: number;
    maxRetries?: number;
}

/** Where the service gets its settings and API key. The VS Code implementation reads settings + SecretStorage + env. */
export interface AIConfigSource {
    getSettings(): AISettings;
    getApiKey(preset: ProviderPreset): Promise<string | undefined>;
}

export interface AIServiceOptions {
    /** Override the transport (tests). */
    transportFactory?: (preset: ProviderPreset) => AITransport;
    sleep?: (ms: number) => Promise<void>;
    log?: (message: string) => void;
}

export interface ResolvedAIConfig {
    preset: ProviderPreset;
    transport: AITransportConfig;
    maxRetries: number;
}

/**
 * Reusable AI service: resolves provider + credentials, calls the transport,
 * retries transient failures with backoff, and surfaces typed errors.
 */
export class AIService {
    private readonly sleep: (ms: number) => Promise<void>;

    constructor(private readonly configSource: AIConfigSource, private readonly options: AIServiceOptions = {}) {
        this.sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
    }

    async resolveConfig(): Promise<ResolvedAIConfig> {
        const settings = this.configSource.getSettings();
        const preset = getProviderPreset(settings.provider);
        const apiKey = await this.configSource.getApiKey(preset);

        if (preset.requiresKey && !apiKey) {
            throw new AIServiceError('MISSING_API_KEY',
                `No API key found for ${preset.label}. Run "CodeGuardian: Set AI API Key" or set the ${preset.envVars.join(' / ')} environment variable before starting VS Code.`);
        }

        const timeoutSeconds = clamp(settings.timeoutSeconds ?? 60, 5, 600);
        return {
            preset,
            maxRetries: clamp(settings.maxRetries ?? 2, 0, 5),
            transport: {
                apiKey,
                baseUrl: (settings.baseUrl?.trim() || preset.baseUrl),
                model: (settings.model?.trim() || preset.defaultModel),
                timeoutMs: timeoutSeconds * 1000
            }
        };
    }

    async complete(request: AICompletionRequest): Promise<AICompletionResponse> {
        const resolved = await this.resolveConfig();
        const transport = this.createTransport(resolved.preset);
        const maxRetries = transport.handlesRetries ? 0 : resolved.maxRetries;

        let attempt = 0;
        for (;;) {
            try {
                return await transport.complete(request, resolved.transport);
            } catch (error) {
                const aiError = error instanceof AIServiceError
                    ? error
                    : new AIServiceError('NETWORK', error instanceof Error ? error.message : String(error), { cause: error });
                if (!aiError.retryable || attempt >= maxRetries || request.signal?.aborted) {
                    throw aiError;
                }
                const delay = Math.min(aiError.retryAfterMs ?? 1000 * 2 ** attempt, 20000);
                this.options.log?.(`AI request failed (${aiError.code}); retrying in ${delay}ms (attempt ${attempt + 1}/${maxRetries})`);
                await this.sleep(delay);
                attempt++;
            }
        }
    }

    private createTransport(preset: ProviderPreset): AITransport {
        if (this.options.transportFactory) {
            return this.options.transportFactory(preset);
        }
        if (preset.protocol === 'anthropic') {
            return new AnthropicTransport();
        }
        return new OpenAICompatibleTransport({
            tokenParam: preset.id === 'openai' ? 'max_completion_tokens' : 'max_tokens'
        });
    }
}

function clamp(value: number, min: number, max: number): number {
    if (!Number.isFinite(value)) {
        return min;
    }
    return Math.min(max, Math.max(min, value));
}
