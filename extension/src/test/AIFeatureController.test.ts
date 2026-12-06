import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as vscode from 'vscode';
import { AIFeatureController, issueFromDiagnostic } from '../commands/AIFeatureController';
import { AIService } from '../ai/AIService';
import { CodeGuardianAI } from '../ai/CodeGuardianAI';
import { FixReviewer } from '../fix/FixReviewer';
import { PanelState } from '../webview/panelState';
import { FakeTransport, StaticConfig, fakeDocument } from './helpers/fakes';

const code = 'function total(items) {\n  return item.reduce((s, x) => s + x.price, 0);\n}\n';
const issue = {
    id: 'i1', severity: 'high' as const, message: "'item' is not defined.", source: 'eslint', issueCode: 'no-undef',
    location: { file: '/p/cart.js', line: 1, column: 9, endLine: 1, endColumn: 13 }
};

class FakePanel {
    states: PanelState[] = [];
    setInfoProvider() {}
    setMessageHandler() {}
    setState(state: PanelState) { this.states.push(state); }
    getState(): PanelState { return this.states.at(-1) ?? { kind: 'idle' }; }
    async reveal() {}
    async refresh() {}
}

function setup(configKey: string | null = 'key-123456789') {
    const transport = new FakeTransport();
    const aiConfigSource = new StaticConfig({ provider: 'groq' }, configKey);
    const ai = new CodeGuardianAI(new AIService(aiConfigSource, { transportFactory: () => transport, sleep: async () => undefined }));
    const panel = new FakePanel();
    const diagnostics = { analyzeDocument: vi.fn(), getIssuesForDocument: vi.fn(() => [issue]), getIssueAtPosition: vi.fn() };
    const aiConfig = { getSettings: () => ({ provider: 'groq' }), getPreset: () => ({ label: 'Groq' }), promptAndStoreApiKey: vi.fn(), selectProvider: vi.fn(), describeKeySource: vi.fn() };
    const reviewer = new FixReviewer();
    const controller = new AIFeatureController(diagnostics as any, panel as any, ai, aiConfig as any, reviewer);
    return { transport, panel, controller, reviewer };
}

describe('AIFeatureController', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('Explain: shows loading, then the AI explanation in the panel', async () => {
        const { transport, panel, controller } = setup();
        transport.reply(JSON.stringify({ summary: 'item is undefined', rootCause: 'typo', whyItHappens: 'w', howToFix: 'use items', prevention: ['lint'], confidence: 0.8 }));
        const document = fakeDocument('/p/cart.js', code);

        await controller.explain({ document, issue });

        expect(panel.states[0]).toMatchObject({ kind: 'loading' });
        const final = panel.getState();
        expect(final).toMatchObject({ kind: 'explanation', issue: { line: 2, column: 10, message: "'item' is not defined." } });
        expect(transport.requests[0].request.user).toContain('>> 2 |   return item.reduce');
    });

    it('Explain without an API key: shows an actionable error and makes no request', async () => {
        const { transport, panel, controller } = setup(null);
        await controller.explain({ document: fakeDocument('/p/cart.js', code), issue });
        expect(transport.requests).toHaveLength(0);
        expect(panel.getState()).toMatchObject({ kind: 'error', code: 'MISSING_API_KEY' });
        expect(vscode.window.showErrorMessage).toHaveBeenCalledWith(expect.stringContaining('No API key'), 'Set API Key', 'Choose Provider');
    });

    it('Explain on API failure: shows the provider error', async () => {
        const { transport, panel, controller } = setup();
        const { AIServiceError } = await import('../ai/types');
        transport.fail(new AIServiceError('SERVER', 'The AI service is temporarily unavailable (HTTP 503).', { status: 503 }))
            .fail(new AIServiceError('SERVER', 'The AI service is temporarily unavailable (HTTP 503).', { status: 503 }))
            .fail(new AIServiceError('SERVER', 'The AI service is temporarily unavailable (HTTP 503).', { status: 503 }));
        await controller.explain({ document: fakeDocument('/p/cart.js', code), issue });
        expect(panel.getState()).toMatchObject({ kind: 'error', code: 'SERVER' });
    });

    it('Fix: shows a diff for review and changes nothing until the developer approves', async () => {
        const { transport, panel, controller } = setup();
        transport.reply(JSON.stringify({ description: 'use items', startLine: 2, endLine: 2, replacement: '  return items.reduce((s, x) => s + x.price, 0);', confidence: 0.9 }));
        const document = fakeDocument('/p/cart.js', code);
        (vscode.workspace.openTextDocument as any).mockResolvedValue(document);

        await controller.fix({ document, issue });

        const state = panel.getState();
        expect(state).toMatchObject({ kind: 'fix', status: 'pending' });
        expect(vscode.commands.executeCommand).toHaveBeenCalledWith('vscode.diff', expect.anything(), expect.anything(), expect.any(String), expect.anything());
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();

        await controller.applyFix((state as any).fixId);
        expect(vscode.workspace.applyEdit).toHaveBeenCalledTimes(1);
        expect(panel.getState()).toMatchObject({ kind: 'fix', status: 'applied' });
    });

    it('Fix rejected: the file is never edited', async () => {
        const { transport, panel, controller } = setup();
        transport.reply(JSON.stringify({ description: 'use items', startLine: 2, endLine: 2, replacement: '  return items.reduce((s, x) => s + x.price, 0);' }));
        const document = fakeDocument('/p/cart.js', code);
        (vscode.workspace.openTextDocument as any).mockResolvedValue(document);
        await controller.fix({ document, issue });
        controller.rejectFix((panel.getState() as any).fixId);
        expect(panel.getState()).toMatchObject({ kind: 'fix', status: 'rejected' });
        await controller.applyFix((panel.getState() as any).fixId);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    });

    it('Fix with an invalid AI response: shows an error and proposes nothing', async () => {
        const { transport, panel, controller, reviewer } = setup();
        transport.reply('{"description":"no lines"}');
        await controller.fix({ document: fakeDocument('/p/cart.js', code), issue });
        expect(panel.getState()).toMatchObject({ kind: 'error', code: 'INVALID_RESPONSE' });
        expect(reviewer.getPending()).toBeUndefined();
    });

    it('Generate Tests: targets the function at the cursor and shows the tests unsaved', async () => {
        const { transport, panel, controller } = setup();
        transport.reply(JSON.stringify({
            framework: 'vitest',
            testCode: "import { it, expect } from 'vitest';\nimport { total } from './cart';\nit('sums prices', () => expect(total([{ price: 2 }])).toBe(2));",
            testCases: [{ name: 'sums prices', kind: 'normal', description: '' }]
        }));
        const document = fakeDocument('/p/cart.js', code);
        (vscode.workspace.openTextDocument as any).mockImplementation(async (arg: any) => (arg?.content ? { ...arg } : document));
        (vscode.workspace.fs.readFile as any).mockRejectedValue(new Error('no package.json'));

        await controller.generateTests(document.uri, new vscode.Position(1, 4));

        expect(panel.getState()).toMatchObject({ kind: 'tests', targetName: 'total', framework: 'vitest' });
        const prompt = transport.requests[0].request.user;
        expect(prompt).toContain('function total(items)');
        expect(prompt).toContain("'./cart'");
        expect(vscode.workspace.fs.writeFile).not.toHaveBeenCalled();
    });

    it('converts diagnostics from other tools into issues', () => {
        const diag = new vscode.Diagnostic(new vscode.Range(3, 2, 3, 8), "Cannot find name 'foo'.", vscode.DiagnosticSeverity.Error);
        diag.source = 'ts';
        diag.code = 2304;
        expect(issueFromDiagnostic(vscode.Uri.file('/p/a.ts'), diag)).toMatchObject({
            severity: 'high', source: 'ts', issueCode: '2304', location: { line: 3, column: 2 }
        });
    });
});
