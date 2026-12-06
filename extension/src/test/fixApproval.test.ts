import { describe, it, expect, beforeEach } from 'vitest';
import * as vscode from 'vscode';
import { applyFixEditToText, computeFixEdit, StaleFixError, windowStillMatches } from '../fix/fixEdit';
import { FixReviewer } from '../fix/FixReviewer';
import { fakeDocument } from './helpers/fakes';

const text = 'function total(items) {\n  return item.reduce((s, x) => s + x, 0);\n}\n';
const window = { startLine: 1, lines: ['function total(items) {', '  return item.reduce((s, x) => s + x, 0);', '}'] };
const fix = { description: 'use items', startLine: 2, endLine: 2, replacement: '  return items.reduce((s, x) => s + x, 0);', confidence: 0.9 };

describe('fix edits', () => {
    it('computes the edit and the previewed document', () => {
        const edit = computeFixEdit(text, window, fix);
        expect(edit).toMatchObject({ startLine0: 1, endLine0: 1, originalText: window.lines[1] });
        expect(applyFixEditToText(text, edit)).toBe(text.replace('item.reduce', 'items.reduce'));
    });

    it('keeps Windows line endings in the preview', () => {
        const crlf = text.replace(/\n/g, '\r\n');
        expect(applyFixEditToText(crlf, computeFixEdit(crlf, window, fix))).toContain('items.reduce((s, x) => s + x, 0);\r\n}');
    });

    it('refuses to build an edit when the code changed since the AI saw it', () => {
        const changed = text.replace('items', 'list');
        expect(windowStillMatches(changed, window)).toBe(false);
        expect(() => computeFixEdit(changed, window, fix)).toThrow(StaleFixError);
    });
});

describe('FixReviewer (user approval)', () => {
    beforeEach(() => {
        (vscode.workspace.applyEdit as any).mockClear();
    });

    it('does not modify the file when a fix is proposed or rejected', async () => {
        const doc = fakeDocument('/p/cart.js', text);
        const reviewer = new FixReviewer();
        const pending = reviewer.propose(doc, window, fix);
        reviewer.reject(pending.id);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
        expect(await reviewer.apply(pending.id)).toBe('stale');
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    });

    it('applies the fix with a WorkspaceEdit only after apply() is called', async () => {
        const doc = fakeDocument('/p/cart.js', text);
        (vscode.workspace.openTextDocument as any).mockResolvedValue(doc);
        const reviewer = new FixReviewer();
        const pending = reviewer.propose(doc, window, fix);
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();

        expect(await reviewer.apply(pending.id)).toBe('applied');
        const edit = (vscode.workspace.applyEdit as any).mock.calls[0][0] as vscode.WorkspaceEdit & { replacements: any[] };
        expect(edit).toBeInstanceOf(vscode.WorkspaceEdit);
        expect(edit.replacements).toHaveLength(1);
        expect(edit.replacements[0].range.start).toMatchObject({ line: 1, character: 0 });
        expect(edit.replacements[0].range.end).toMatchObject({ line: 1, character: window.lines[1].length });
        expect(edit.replacements[0].text).toBe(fix.replacement);
        expect(reviewer.getPending()).toBeUndefined();
    });

    it('refuses to apply if the document was edited after the fix was generated', async () => {
        const doc = fakeDocument('/p/cart.js', text);
        (vscode.workspace.openTextDocument as any).mockResolvedValue(doc);
        const reviewer = new FixReviewer();
        const pending = reviewer.propose(doc, window, fix);
        (doc as any).setText(text + '// edited\n');
        expect(await reviewer.apply(pending.id)).toBe('stale');
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    });

    it('ignores an apply for an older fix id', async () => {
        const doc = fakeDocument('/p/cart.js', text);
        const reviewer = new FixReviewer();
        const first = reviewer.propose(doc, window, fix);
        reviewer.propose(doc, window, fix);
        expect(await reviewer.apply(first.id)).toBe('stale');
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    });

    it('serves the proposed file content for the diff view', async () => {
        const doc = fakeDocument('/p/cart.js', text);
        (vscode.workspace.openTextDocument as any).mockResolvedValue(doc);
        const reviewer = new FixReviewer();
        const pending = reviewer.propose(doc, window, fix);
        await reviewer.showDiff(pending);
        const [, , proposedUri] = (vscode.commands.executeCommand as any).mock.calls.at(-1);
        expect(reviewer.provideTextDocumentContent(proposedUri)).toContain('items.reduce');
        expect(vscode.workspace.applyEdit).not.toHaveBeenCalled();
    });
});
