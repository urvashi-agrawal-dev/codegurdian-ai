import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as vscode from 'vscode';
import { SessionTracker, KeyValueStore } from '../services/SessionTracker';
import { parseDocComment } from '../ai/responseParsers';
import { AIService } from '../ai/AIService';
import { CodeGuardianAI } from '../ai/CodeGuardianAI';
import { AIFeatureController } from '../commands/AIFeatureController';
import { FixReviewer } from '../fix/FixReviewer';
import { FakeTransport, StaticConfig, fakeDocument } from './helpers/fakes';

class MemoryStore implements KeyValueStore {
    data = new Map<string, unknown>();
    get<T>(key: string, d: T): T { return (this.data.has(key) ? this.data.get(key) : d) as T; }
    async update(key: string, value: unknown) { this.data.set(key, value); }
}

describe('SessionTracker', () => {
    it('counts session events and persists fix/explanation feedback across sessions', () => {
        const store = new MemoryStore();
        const first = new SessionTracker(store);
        first.record('explanation');
        first.record('fixApplied', { file: 'a.js', line: 3, detail: 'x' });
        first.record('fixRejected');
        first.record('explanationHelpful');
        first.recordIssues('a.js', 4);
        expect(first.count('explanation')).toBe(1);
        expect(first.totalOpenIssues()).toBe(4);

        const second = new SessionTracker(store);
        expect(second.count('fixApplied')).toBe(0);
        expect(second.getFeedback()).toEqual({ fixesApplied: 1, fixesRejected: 1, explanationsHelpful: 1, explanationsNotHelpful: 0 });
        expect(second.fixAcceptanceRate()).toBe(0.5);
    });

    it('adds a "keep it small" hint to fix prompts after mostly rejected fixes', () => {
        const tracker = new SessionTracker(new MemoryStore());
        expect(tracker.feedbackHint()).toBeUndefined();
        tracker.record('fixRejected');
        tracker.record('fixRejected');
        tracker.record('fixApplied');
        expect(tracker.feedbackHint()).toContain('rejected 2 of the last 3');
    });

    it('writes a markdown summary including applied fixes', () => {
        const tracker = new SessionTracker(new MemoryStore());
        tracker.record('fixApplied', { file: 'src/cart.js', line: 6, detail: "'item' is not defined" });
        const md = tracker.summaryMarkdown();
        expect(md).toContain('| Fixes applied | 1 |');
        expect(md).toContain("src/cart.js:6 — 'item' is not defined");
    });
});

describe('parseDocComment', () => {
    it('accepts one JSDoc block and indents it', () => {
        const doc = parseDocComment(JSON.stringify({ docComment: '/**\n * Divides a by b.\n * @param a dividend\n */' }), '  ');
        expect(doc.docComment).toBe('  /**\n   * Divides a by b.\n   * @param a dividend\n   */');
    });

    it('rejects anything that is not a single doc comment', () => {
        expect(() => parseDocComment('{"docComment":"// divides"}')).toThrow(/documentation comment/);
        expect(() => parseDocComment('{"docComment":"/** a */ code(); /** b */"}')).toThrow();
    });
});

describe('Generate documentation (controller)', () => {
    beforeEach(() => vi.clearAllMocks());

    it('proposes the comment above the function and only inserts it after approval', async () => {
        const transport = new FakeTransport().reply(JSON.stringify({ docComment: '/**\n * Divides two numbers.\n * @param a - dividend\n * @param b - divisor\n * @returns the quotient\n * @throws if b is 0\n */' }));
        const ai = new CodeGuardianAI(new AIService(new StaticConfig(), { transportFactory: () => transport }));
        const states: any[] = [];
        const panel = { setInfoProvider() {}, setMessageHandler() {}, setState: (s: any) => states.push(s), getState: () => states.at(-1) ?? { kind: 'idle' }, reveal: async () => {}, refresh: async () => {} };
        const session = new SessionTracker(new MemoryStore());
        const controller = new AIFeatureController({ analyzeDocument: vi.fn(), getIssuesForDocument: () => [] } as any, panel as any, ai,
            { getSettings: () => ({ provider: 'groq' }), getPreset: () => ({ label: 'Groq' }) } as any, new FixReviewer(), session);
        const code = 'const x = 1;\nexport function divide(a: number, b: number): number {\n  return a / b;\n}\n';
        const document = fakeDocument('/p/math.ts', code, 'typescript');
        (vscode.workspace.openTextDocument as any).mockResolvedValue(document);

        await controller.generateDocs(document.uri, new vscode.Position(2, 2));

        const state = states.at(-1);
        expect(state).toMatchObject({ kind: 'fix', status: 'pending', fix: { startLine: 2, endLine: 2 } });
        expect(state.fix.replacement).toBe('/**\n * Divides two numbers.\n * @param a - dividend\n * @param b - divisor\n * @returns the quotient\n * @throws if b is 0\n */\nexport function divide(a: number, b: number): number {');
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
        expect(session.count('docsGenerated')).toBe(1);

        await controller.applyFix(state.fixId);
        expect(vscode.workspace.applyEdit).toHaveBeenCalledTimes(1);
        expect(session.count('fixApplied')).toBe(1);
    });
});
