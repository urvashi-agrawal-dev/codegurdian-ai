import { describe, it, expect } from 'vitest';
import { escapeHtml, renderPanel, renderState } from '../webview/panelHtml';
import { parsePanelMessage } from '../webview/panelState';

const info = { providerLabel: 'Groq', model: 'm', keySource: 'not set', activeFile: 'a.js', issues: [] };
const issue = { message: 'x is <b>bad</b>', source: 'eslint', severity: 'high', line: 1, column: 1 };

describe('panel rendering', () => {
    it('escapes AI-generated text so it cannot inject HTML or scripts', () => {
        const html = renderState({
            kind: 'explanation', file: 'a.js', issue, model: 'm',
            explanation: { summary: '<img src=x onerror=alert(1)>', rootCause: 'r', whyItHappens: '', howToFix: 'h', prevention: ['<script>'], confidence: 1 }
        });
        expect(html).not.toContain('<img');
        expect(html).not.toContain('<script>');
        expect(html).toContain('&lt;img src=x');
        expect(escapeHtml(`"'&`)).toBe('&quot;&#39;&amp;');
    });

    it('shows apply/reject buttons only while a fix is pending', () => {
        const base = { kind: 'fix' as const, file: 'a.js', issue, model: 'm', original: 'old', fixId: 7,
            fix: { description: 'd', startLine: 1, endLine: 1, replacement: 'new', confidence: 0.5 } };
        expect(renderState({ ...base, status: 'pending' })).toContain('data-action="applyFix" data-fixid="7"');
        expect(renderState({ ...base, status: 'applied' })).not.toContain('applyFix');
        expect(renderState({ ...base, status: 'rejected' })).toContain('not changed');
    });

    it('offers key setup on missing-key errors and states that tests were not executed', () => {
        expect(renderState({ kind: 'error', title: 't', message: 'm', code: 'MISSING_API_KEY' })).toContain('setApiKey');
        const tests = renderState({ kind: 'tests', file: 'a.ts', targetName: 'f', model: 'm', framework: 'vitest',
            tests: { framework: 'vitest', testCode: 'it()', testCases: [], notes: '' } });
        expect(tests).toContain('not executed');
    });

    it('sets a strict Content-Security-Policy with a script nonce', () => {
        const html = renderPanel({ kind: 'idle' }, info, 'abc123', 'vscode-resource:');
        expect(html).toContain("script-src 'nonce-abc123'");
        expect(html).toContain('<script nonce="abc123">');
        expect(html).not.toMatch(/onclick=/);
    });
});

describe('panel messages', () => {
    it('accepts valid messages and rejects malformed ones', () => {
        expect(parsePanelMessage({ type: 'explainIssue', index: 2 })).toEqual({ type: 'explainIssue', index: 2 });
        expect(parsePanelMessage({ type: 'applyFix', fixId: 1 })).toEqual({ type: 'applyFix', fixId: 1 });
        expect(parsePanelMessage({ type: 'explainIssue' })).toBeUndefined();
        expect(parsePanelMessage({ type: 'applyFix', fixId: -1 })).toBeUndefined();
        expect(parsePanelMessage({ type: 'runShell' })).toBeUndefined();
        expect(parsePanelMessage(null)).toBeUndefined();
    });
});
