import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import * as http from 'http';
import { AddressInfo } from 'net';
import { AIService } from '../ai/AIService';
import { CodeGuardianAI } from '../ai/CodeGuardianAI';
import { StaticConfig } from './helpers/fakes';

/**
 * End-to-end over real HTTP with Node's global fetch, against a local server that
 * imitates an OpenAI-compatible provider. No external network or API key is used.
 */
describe('AI service over real HTTP (local OpenAI-compatible server)', () => {
    let server: http.Server;
    let baseUrl: string;
    const received: any[] = [];
    let mode: 'ok' | 'rate-limit-once' | 'unauthorized' = 'ok';
    let hits = 0;

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            let body = '';
            req.on('data', chunk => (body += chunk));
            req.on('end', () => {
                hits++;
                received.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });
                if (mode === 'unauthorized') {
                    res.writeHead(401, { 'content-type': 'application/json' });
                    res.end(JSON.stringify({ error: { message: 'Invalid API Key' } }));
                    return;
                }
                if (mode === 'rate-limit-once' && hits === 1) {
                    res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '0' });
                    res.end(JSON.stringify({ error: { message: 'Rate limit reached' } }));
                    return;
                }
                res.writeHead(200, { 'content-type': 'application/json' });
                res.end(JSON.stringify({
                    model: 'local-test-model',
                    choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({
                        summary: 'item is not defined', rootCause: 'typo', whyItHappens: 'w', howToFix: 'use items', prevention: [], confidence: 0.7
                    }) } }]
                }));
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    });

    afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

    const context = {
        filePath: 'cart.js', languageId: 'javascript',
        issue: { message: "'item' is not defined.", source: 'eslint', severity: 'high', line: 1, column: 8 },
        window: { startLine: 1, lines: ['return item.price;'] }
    };

    function ai(maxRetries = 2) {
        return new CodeGuardianAI(new AIService(
            new StaticConfig({ provider: 'custom', baseUrl, model: 'local-model', maxRetries }, 'local-key-123456'),
            { sleep: async () => undefined }));
    }

    it('sends the request and parses the explanation', async () => {
        mode = 'ok'; hits = 0; received.length = 0;
        const { result, model } = await ai().explainIssue(context);
        expect(result.summary).toBe('item is not defined');
        expect(model).toBe('local-test-model');
        expect(received[0].url).toBe('/v1/chat/completions');
        expect(received[0].auth).toBe('Bearer local-key-123456');
        expect(received[0].body.model).toBe('local-model');
    });

    it('retries after HTTP 429 and then succeeds', async () => {
        mode = 'rate-limit-once'; hits = 0; received.length = 0;
        const { result } = await ai().explainIssue(context);
        expect(result.howToFix).toBe('use items');
        expect(hits).toBe(2);
    });

    it('reports invalid keys clearly', async () => {
        mode = 'unauthorized'; hits = 0;
        await expect(ai().explainIssue(context)).rejects.toMatchObject({ code: 'AUTHENTICATION' });
        expect(hits).toBe(1);
    });

    it('reports an unreachable provider as a network error', async () => {
        const unreachable = new CodeGuardianAI(new AIService(
            new StaticConfig({ provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', model: 'm', maxRetries: 0 }, 'k-123456789')));
        await expect(unreachable.explainIssue(context)).rejects.toMatchObject({ code: 'NETWORK' });
    });
});
