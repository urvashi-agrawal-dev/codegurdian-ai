import Anthropic from '@anthropic-ai/sdk';
import { AICompletionRequest, AICompletionResponse, AIServiceError, AITransport, AITransportConfig } from './types';
import { errorFromStatus, redactSecrets } from './httpErrors';

/**
 * Anthropic Claude via the official SDK. The SDK retries 429/5xx itself
 * (2 retries by default), so AIService does not add its own retry loop here.
 */
export class AnthropicTransport implements AITransport {
    readonly handlesRetries = true;

    constructor(private readonly clientFactory: (config: AITransportConfig) => Anthropic = defaultClientFactory) {}

    async complete(request: AICompletionRequest, config: AITransportConfig): Promise<AICompletionResponse> {
        const client = this.clientFactory(config);
        try {
            const response = await client.beta.messages.create({
                model: config.model,
                max_tokens: request.maxTokens ?? 16000,
                system: request.system,
                messages: [{ role: 'user', content: request.user }],
                // If the model declines on policy grounds, let the API retry on its default fallback model.
                betas: ['server-side-fallback-2026-07-01'],
                fallbacks: 'default'
            }, { signal: request.signal });

            if (response.stop_reason === 'refusal') {
                throw new AIServiceError('REFUSED', 'Claude declined to answer this request.');
            }
            const text = response.content
                .map(block => (block.type === 'text' ? block.text : ''))
                .join('');
            if (!text.trim()) {
                throw new AIServiceError('INVALID_RESPONSE', 'Claude returned an empty response.');
            }
            return { text, model: response.model, truncated: response.stop_reason === 'max_tokens' };
        } catch (error) {
            throw mapAnthropicError(error, config);
        }
    }
}

function defaultClientFactory(config: AITransportConfig): Anthropic {
    return new Anthropic({
        apiKey: config.apiKey,
        baseURL: config.baseUrl || undefined,
        timeout: config.timeoutMs
    });
}

export function mapAnthropicError(error: unknown, config: AITransportConfig): AIServiceError {
    if (error instanceof AIServiceError) {
        return error;
    }
    // Most specific first: the timeout and abort classes extend APIConnectionError / APIError.
    if (error instanceof Anthropic.APIUserAbortError) {
        return new AIServiceError('CANCELLED', 'The AI request was cancelled.');
    }
    if (error instanceof Anthropic.APIConnectionTimeoutError) {
        return new AIServiceError('TIMEOUT',
            `Claude did not respond within ${Math.round(config.timeoutMs / 1000)} seconds. Try again, or raise "codeguardian.ai.timeoutSeconds".`);
    }
    if (error instanceof Anthropic.APIConnectionError) {
        return new AIServiceError('NETWORK', 'Could not reach the Anthropic API. Check your internet connection.', { cause: error });
    }
    if (error instanceof Anthropic.APIError && typeof error.status === 'number') {
        const retryAfter = Number(error.headers?.get?.('retry-after'));
        return errorFromStatus(error.status, redactSecrets(error.message, [config.apiKey]),
            Number.isFinite(retryAfter) ? retryAfter * 1000 : undefined);
    }
    const message = error instanceof Error ? error.message : String(error);
    return new AIServiceError('NETWORK', redactSecrets(message, [config.apiKey]), { cause: error });
}
