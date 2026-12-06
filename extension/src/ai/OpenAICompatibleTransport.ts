import { AICompletionRequest, AICompletionResponse, AIServiceError, AITransport, AITransportConfig } from './types';
import { errorFromStatus, parseRetryAfter, redactSecrets } from './httpErrors';

type FetchLike = (input: string, init?: any) => Promise<{
    ok: boolean;
    status: number;
    headers: { get(name: string): string | null };
    text(): Promise<string>;
}>;

export interface OpenAICompatibleOptions {
    /** Name of the output-length field. OpenAI's newer models only accept `max_completion_tokens`. */
    tokenParam?: 'max_tokens' | 'max_completion_tokens';
    /** Injected for tests; defaults to the global fetch available in Node 18+ / VS Code. */
    fetchImpl?: FetchLike;
}

/**
 * Calls any OpenAI-compatible `/chat/completions` endpoint
 * (OpenAI, Groq, Gemini's compatibility endpoint, OpenRouter, Ollama, LM Studio...).
 */
export class OpenAICompatibleTransport implements AITransport {
    readonly handlesRetries = false;
    private readonly fetchImpl: FetchLike;
    private readonly tokenParam: 'max_tokens' | 'max_completion_tokens';

    constructor(options: OpenAICompatibleOptions = {}) {
        this.tokenParam = options.tokenParam ?? 'max_tokens';
        const globalFetch = (globalThis as any).fetch as FetchLike | undefined;
        const impl = options.fetchImpl ?? globalFetch;
        if (!impl) {
            throw new Error('fetch is not available in this runtime (Node 18+ is required).');
        }
        this.fetchImpl = impl;
    }

    async complete(request: AICompletionRequest, config: AITransportConfig): Promise<AICompletionResponse> {
        try {
            return await this.send(request, config, Boolean(request.json));
        } catch (error) {
            // Some OpenAI-compatible servers do not support JSON mode. Retry once without it;
            // the prompt itself still asks for JSON and the parser validates the result.
            if (request.json && error instanceof AIServiceError && error.code === 'BAD_REQUEST' && error.status === 400
                && /response_format|json/i.test(error.message)) {
                return this.send(request, config, false);
            }
            throw error;
        }
    }

    private async send(request: AICompletionRequest, config: AITransportConfig, jsonMode: boolean): Promise<AICompletionResponse> {
        if (!config.baseUrl) {
            throw new AIServiceError('BAD_REQUEST', 'No AI base URL is configured. Set "codeguardian.ai.baseUrl".');
        }
        if (!config.model) {
            throw new AIServiceError('BAD_REQUEST', 'No AI model is configured. Set "codeguardian.ai.model".');
        }

        const url = `${config.baseUrl.replace(/\/+$/, '')}/chat/completions`;
        const body: Record<string, unknown> = {
            model: config.model,
            messages: [
                { role: 'system', content: request.system },
                { role: 'user', content: request.user }
            ],
            [this.tokenParam]: request.maxTokens ?? 4096
        };
        if (jsonMode) {
            body.response_format = { type: 'json_object' };
        }

        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (config.apiKey) {
            headers.Authorization = `Bearer ${config.apiKey}`;
        }

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
            timedOut = true;
            controller.abort();
        }, config.timeoutMs);
        const onExternalAbort = () => controller.abort();
        request.signal?.addEventListener('abort', onExternalAbort);

        let response: Awaited<ReturnType<FetchLike>>;
        let rawText: string;
        try {
            response = await this.fetchImpl(url, {
                method: 'POST',
                headers,
                body: JSON.stringify(body),
                signal: controller.signal
            });
            rawText = await response.text();
        } catch (error) {
            if (request.signal?.aborted) {
                throw new AIServiceError('CANCELLED', 'The AI request was cancelled.');
            }
            if (timedOut) {
                throw new AIServiceError('TIMEOUT',
                    `The AI provider did not respond within ${Math.round(config.timeoutMs / 1000)} seconds. Try again, or raise "codeguardian.ai.timeoutSeconds".`);
            }
            const reason = error instanceof Error ? error.message : String(error);
            throw new AIServiceError('NETWORK',
                `Could not reach the AI provider at ${config.baseUrl}. Check your internet connection or base URL. (${redactSecrets(reason, [config.apiKey])})`,
                { cause: error });
        } finally {
            clearTimeout(timer);
            request.signal?.removeEventListener('abort', onExternalAbort);
        }

        if (!response.ok) {
            const providerMessage = redactSecrets(extractProviderError(rawText), [config.apiKey]);
            throw errorFromStatus(response.status, providerMessage, parseRetryAfter(response.headers.get('retry-after')));
        }

        let data: any;
        try {
            data = JSON.parse(rawText);
        } catch {
            throw new AIServiceError('INVALID_RESPONSE', 'The AI provider returned a response that is not valid JSON.');
        }

        const choice = data?.choices?.[0];
        const content = choice?.message?.content;
        const text = typeof content === 'string'
            ? content
            : Array.isArray(content) ? content.map((part: any) => part?.text ?? '').join('') : '';
        if (!text.trim()) {
            if (choice?.finish_reason === 'content_filter') {
                throw new AIServiceError('REFUSED', 'The AI provider declined to answer this request (content filter).');
            }
            throw new AIServiceError('INVALID_RESPONSE', 'The AI provider returned an empty response.');
        }

        return {
            text,
            model: typeof data.model === 'string' ? data.model : config.model,
            truncated: choice?.finish_reason === 'length'
        };
    }
}

function extractProviderError(rawText: string): string {
    try {
        const parsed = JSON.parse(rawText);
        const error = Array.isArray(parsed) ? parsed[0]?.error : parsed?.error;
        const message = typeof error === 'string' ? error : error?.message;
        if (typeof message === 'string') {
            return message.slice(0, 300);
        }
    } catch {
        // not JSON
    }
    return rawText.slice(0, 200);
}
