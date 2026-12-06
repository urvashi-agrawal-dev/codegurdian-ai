import { describe, it, expect, vi } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import { activate, deactivate } from '../extension';

/**
 * Activation smoke test with the in-memory vscode stand-in. It cannot replace
 * running inside VS Code, but it checks that activate() completes and that every
 * command and view declared in package.json is actually registered.
 */
describe('extension activation', () => {
    it('activates and registers every contributed command, the panel and quick fixes', () => {
        const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '../../package.json'), 'utf8'));
        const context: any = {
            subscriptions: [],
            secrets: { get: vi.fn(async () => undefined), store: vi.fn(), delete: vi.fn(), onDidChange: vi.fn() },
            globalState: { get: vi.fn(() => false), update: vi.fn() },
            extensionUri: vscode.Uri.file('/ext')
        };

        activate(context);

        expect(vscode.window.showErrorMessage).not.toHaveBeenCalled();
        const registered = (vscode.commands.registerCommand as any).mock.calls.map((c: any[]) => c[0]);
        for (const command of pkg.contributes.commands.map((c: any) => c.command)) {
            expect(registered, `command ${command} is declared but not registered`).toContain(command);
        }
        const viewIds = (vscode.window.registerWebviewViewProvider as any).mock.calls.map((c: any[]) => c[0]);
        expect(viewIds).toContain(pkg.contributes.views.codeguardian[0].id);
        expect(vscode.languages.registerCodeActionsProvider).toHaveBeenCalled();
        expect(vscode.workspace.registerTextDocumentContentProvider).toHaveBeenCalledWith('codeguardian-fix', expect.anything());
        expect(pkg.contributes.configuration.properties['codeguardian.ai.apiKey']).toBeUndefined();
        expect(context.subscriptions.length).toBeGreaterThan(10);
        deactivate();
    });
});
