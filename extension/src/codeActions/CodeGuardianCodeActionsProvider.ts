import * as vscode from 'vscode';
import { CodeIssue } from '@codeguardian/shared';
import { DiagnosticsProvider } from '../diagnostics/DiagnosticsProvider';
import { issueFromDiagnostic } from '../commands/AIFeatureController';

/**
 * Light-bulb actions: "Explain with CodeGuardian AI" and "Fix with CodeGuardian AI"
 * for CodeGuardian diagnostics and for diagnostics from other tools (e.g. VS Code's
 * built-in TypeScript checker), plus "Generate tests" for function-related issues.
 */
export class CodeGuardianCodeActionsProvider implements vscode.CodeActionProvider {
    public static readonly providedCodeActionKinds = [
        vscode.CodeActionKind.QuickFix,
        vscode.CodeActionKind.Refactor
    ];

    constructor(private readonly diagnosticsProvider: DiagnosticsProvider) {}

    provideCodeActions(
        document: vscode.TextDocument,
        _range: vscode.Range | vscode.Selection,
        context: vscode.CodeActionContext
    ): vscode.CodeAction[] {
        const actions: vscode.CodeAction[] = [];
        const seen = new Set<string>();

        for (const diagnostic of context.diagnostics) {
            const issue = diagnostic.source === 'CodeGuardian AI'
                ? this.getIssueForDiagnostic(document, diagnostic)
                : issueFromDiagnostic(document.uri, diagnostic);
            if (!issue) {
                continue;
            }
            const key = `${diagnostic.range.start.line}:${diagnostic.range.start.character}:${diagnostic.message}`;
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            actions.push(...this.createActionsForIssue(document, issue, diagnostic));
        }
        return actions;
    }

    private getIssueForDiagnostic(document: vscode.TextDocument, diagnostic: vscode.Diagnostic): CodeIssue | undefined {
        return this.diagnosticsProvider.getIssuesForDocument(document.uri).find(issue =>
            issue.location.line === diagnostic.range.start.line &&
            issue.location.column === diagnostic.range.start.character &&
            issue.message === diagnostic.message
        );
    }

    private createActionsForIssue(document: vscode.TextDocument, issue: CodeIssue, diagnostic: vscode.Diagnostic): vscode.CodeAction[] {
        const short = issue.message.length > 50 ? `${issue.message.slice(0, 47)}…` : issue.message;
        const args = [document.uri, diagnostic.range.start, issue];

        const explain = new vscode.CodeAction(`Explain with CodeGuardian AI: ${short}`, vscode.CodeActionKind.QuickFix);
        explain.command = { command: 'codeguardian.explainIssueAtPosition', title: 'Explain Issue', arguments: args };
        explain.diagnostics = [diagnostic];

        const fix = new vscode.CodeAction(`Fix with CodeGuardian AI (review first): ${short}`, vscode.CodeActionKind.QuickFix);
        fix.command = { command: 'codeguardian.fixIssueAtPosition', title: 'Fix Issue', arguments: args };
        fix.diagnostics = [diagnostic];

        const actions = [explain, fix];
        if (this.isFunctionRelated(issue)) {
            const tests = new vscode.CodeAction('Generate tests with CodeGuardian AI', vscode.CodeActionKind.Refactor);
            tests.command = { command: 'codeguardian.generateTestsAtPosition', title: 'Generate Tests', arguments: args };
            actions.push(tests);
        }
        return actions;
    }

    private isFunctionRelated(issue: CodeIssue): boolean {
        return issue.issueCode === 'missing-return-type' || issue.category === 'function-signature';
    }
}
