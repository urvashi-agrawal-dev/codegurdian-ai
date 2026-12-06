import * as vscode from 'vscode';
import { CodeWindow, FixSuggestion } from '../ai/featureTypes';
import { applyFixEditToText, computeFixEdit, FixEdit } from './fixEdit';

export const PROPOSED_FIX_SCHEME = 'codeguardian-fix';

export interface PendingFix {
    id: number;
    uri: vscode.Uri;
    documentVersion: number;
    window: CodeWindow;
    fix: FixSuggestion;
    edit: FixEdit;
}

export type FixDecision = 'applied' | 'rejected' | 'stale' | 'failed';

/**
 * Holds an AI fix until the developer approves it. Nothing is written to the
 * file until `apply()` is called from an explicit user action.
 */
export class FixReviewer implements vscode.TextDocumentContentProvider {
    private readonly proposals = new Map<string, string>();
    private readonly changeEmitter = new vscode.EventEmitter<vscode.Uri>();
    readonly onDidChange = this.changeEmitter.event;
    private pending: PendingFix | undefined;
    private nextId = 1;

    provideTextDocumentContent(uri: vscode.Uri): string {
        return this.proposals.get(uri.toString()) ?? '';
    }

    getPending(): PendingFix | undefined {
        return this.pending;
    }

    /** Store a fix for review. Throws StaleFixError if the document no longer matches. */
    propose(document: vscode.TextDocument, window: CodeWindow, fix: FixSuggestion): PendingFix {
        const edit = computeFixEdit(document.getText(), window, fix);
        this.pending = {
            id: this.nextId++,
            uri: document.uri,
            documentVersion: document.version,
            window,
            fix,
            edit
        };
        return this.pending;
    }

    /** Open a side-by-side diff of the current file and the file with the fix applied. */
    async showDiff(pending: PendingFix): Promise<void> {
        const document = await vscode.workspace.openTextDocument(pending.uri);
        const proposedUri = vscode.Uri.from({
            scheme: PROPOSED_FIX_SCHEME,
            path: pending.uri.path,
            query: `fix=${pending.id}`
        });
        this.proposals.set(proposedUri.toString(), applyFixEditToText(document.getText(), pending.edit));
        this.changeEmitter.fire(proposedUri);
        const name = pending.uri.path.split('/').pop() ?? 'file';
        await vscode.commands.executeCommand('vscode.diff', pending.uri, proposedUri,
            `${name}: current ↔ CodeGuardian fix (review)`, { preview: true, viewColumn: vscode.ViewColumn.Beside });
    }

    /** Apply the pending fix with a WorkspaceEdit. Only called after the user clicks "Apply". */
    async apply(id: number): Promise<FixDecision> {
        const pending = this.pending;
        if (!pending || pending.id !== id) {
            return 'stale';
        }
        const document = await vscode.workspace.openTextDocument(pending.uri);
        if (document.version !== pending.documentVersion) {
            this.pending = undefined;
            return 'stale';
        }
        const lastLine = document.lineAt(pending.edit.endLine0);
        const range = new vscode.Range(pending.edit.startLine0, 0, pending.edit.endLine0, lastLine.text.length);
        const workspaceEdit = new vscode.WorkspaceEdit();
        workspaceEdit.replace(pending.uri, range, pending.edit.newText);
        const ok = await vscode.workspace.applyEdit(workspaceEdit);
        this.pending = undefined;
        return ok ? 'applied' : 'failed';
    }

    reject(id: number): FixDecision {
        if (this.pending?.id === id) {
            this.pending = undefined;
        }
        return 'rejected';
    }

    dispose(): void {
        this.changeEmitter.dispose();
        this.proposals.clear();
    }
}
