import { AIServiceError } from './types';

/** Parse a Retry-After header (seconds or HTTP date) into milliseconds. */
export function parseRetryAfter(value: string | null | undefined, now: number = Date.now()): number | undefined {
    if (!value) {
        return undefined;
    }
    const seconds = Number(value);
    if (Number.isFinite(seconds)) {
        return Math.max(0, seconds * 1000);
    }
    const date = Date.parse(value);
    if (!Number.isNaN(date)) {
        return Math.max(0, date - now);
    }
    return undefined;
}

/** Map an HTTP status from any provider to a typed, user-readable error. */
export function errorFromStatus(status: number, providerMessage: string, retryAfterMs?: number): AIServiceError {
    const detail = providerMessage ? ` Provider said: ${providerMessage}` : '';
    if (status === 401 || status === 403) {
        return new AIServiceError('AUTHENTICATION',
            `The AI provider rejected the API key (HTTP ${status}). Run "CodeGuardian: Set AI API Key" to update it.${detail}`,
            { status });
    }
    if (status === 429) {
        return new AIServiceError('RATE_LIMIT',
            `The AI provider is rate limiting requests (HTTP 429). Wait a moment and try again.${detail}`,
            { status, retryAfterMs });
    }
    if (status === 408) {
        return new AIServiceError('TIMEOUT', `The AI provider timed out (HTTP 408).${detail}`, { status });
    }
    if (status >= 500) {
        return new AIServiceError('SERVER',
            `The AI service is temporarily unavailable (HTTP ${status}).${detail}`, { status, retryAfterMs });
    }
    if (status === 404) {
        return new AIServiceError('BAD_REQUEST',
            `The AI endpoint or model was not found (HTTP 404). Check "codeguardian.ai.model" and "codeguardian.ai.baseUrl".${detail}`,
            { status });
    }
    return new AIServiceError('BAD_REQUEST', `The AI provider rejected the request (HTTP ${status}).${detail}`, { status });
}

/** Remove anything that looks like a credential from text before showing or logging it. */
export function redactSecrets(text: string, secrets: Array<string | undefined> = []): string {
    let result = text;
    for (const secret of secrets) {
        if (secret && secret.length >= 6) {
            result = result.split(secret).join('***');
        }
    }
    return result.replace(/\b(sk|gsk|sk-ant|sk-or|AIza)[-_A-Za-z0-9]{12,}/g, '***');
}
