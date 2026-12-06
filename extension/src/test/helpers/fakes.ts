import * as vscode from 'vscode';
import { AITransport, AICompletionRequest, AICompletionResponse, AITransportConfig } from '../../ai/types';
import { AIConfigSource, AISettings } from '../../ai/AIService';
import { ProviderPreset } from '../../ai/providers';

/** A TextDocument good enough for analyzers and the fix reviewer. */
export function fakeDocument(fileName: string, text: string, languageId = 'javascript', version = 1): vscode.TextDocument {
    let content = text;
    const doc: any = {
        uri: vscode.Uri.file(fileName),
        fileName,
        languageId,
        version,
        getText: (range?: vscode.Range) => {
            if (!range) {
                return content;
            }
            const lines = content.split('\n');
            return lines.slice(range.start.line, range.end.line + 1).join('\n');
        },
        lineAt: (line: number) => ({ text: content.split('\n')[line] ?? '' }),
        setText: (value: string) => { content = value; doc.version++; }
    };
    return doc as vscode.TextDocument;
}

/** Records every request and replies with queued responses or errors. */
export class FakeTransport implements AITransport {
    readonly requests: Array<{ request: AICompletionRequest; config: AITransportConfig }> = [];
    private queue: Array<AICompletionResponse | Error> = [];

    constructor(public readonly handlesRetries = false) {}

    reply(text: string, extra: Partial<AICompletionResponse> = {}): this {
        this.queue.push({ text, model: 'fake-model', truncated: false, ...extra });
        return this;
    }

    fail(error: Error): this {
        this.queue.push(error);
        return this;
    }

    async complete(request: AICompletionRequest, config: AITransportConfig): Promise<AICompletionResponse> {
        this.requests.push({ request, config });
        const next = this.queue.shift();
        if (!next) {
            throw new Error('FakeTransport: no response queued');
        }
        if (next instanceof Error) {
            throw next;
        }
        return next;
    }
}

export class StaticConfig implements AIConfigSource {
    /** Pass `null` for "no key configured" (an explicit `undefined` would pick up the default). */
    constructor(public settings: AISettings = { provider: 'groq' }, public key: string | null = 'test-key-123456') {}
    getSettings(): AISettings { return this.settings; }
    async getApiKey(_preset: ProviderPreset): Promise<string | undefined> { return this.key ?? undefined; }
}
