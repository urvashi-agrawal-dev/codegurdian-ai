/**
 * Core types for the CodeGuardian AI service layer.
 *
 * Nothing in this folder imports `vscode`, so the whole AI layer can be unit
 * tested in plain Node and reused outside the extension (e.g. by a future backend).
 */

export type AIErrorCode =
    | 'MISSING_API_KEY'
    | 'AUTHENTICATION'
    | 'RATE_LIMIT'
    | 'TIMEOUT'
    | 'NETWORK'
    | 'SERVER'
    | 'BAD_REQUEST'
    | 'CANCELLED'
    | 'INVALID_RESPONSE'
    | 'REFUSED';

/** A typed error with a user-facing message. Never contains the API key. */
export class AIServiceError extends Error {
    constructor(
        public readonly code: AIErrorCode,
        message: string,
        public readonly options: { status?: number; retryAfterMs?: number; cause?: unknown } = {}
    ) {
        super(message);
        this.name = 'AIServiceError';
    }

    get status(): number | undefined {
        return this.options.status;
    }

    get retryAfterMs(): number | undefined {
        return this.options.retryAfterMs;
    }

    /** Whether repeating the same request later could succeed. */
    get retryable(): boolean {
        return this.code === 'RATE_LIMIT' || this.code === 'SERVER' || this.code === 'TIMEOUT' || this.code === 'NETWORK';
    }
}

export interface AICompletionRequest {
    system: string;
    user: string;
    maxTokens?: number;
    /** Ask the provider for a JSON object response where supported. */
    json?: boolean;
    signal?: AbortSignal;
}

export interface AICompletionResponse {
    text: string;
    model: string;
    /** True when the provider stopped because it hit the token limit. */
    truncated: boolean;
}

export interface AITransportConfig {
    apiKey: string | undefined;
    baseUrl: string;
    model: string;
    timeoutMs: number;
}

/** A single provider protocol (OpenAI-compatible HTTP, Anthropic SDK, ...). */
export interface AITransport {
    /** True when the transport retries rate limits / 5xx itself (so AIService must not). */
    readonly handlesRetries: boolean;
    complete(request: AICompletionRequest, config: AITransportConfig): Promise<AICompletionResponse>;
}
