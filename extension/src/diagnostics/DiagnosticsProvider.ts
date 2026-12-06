import * as vscode from 'vscode';
import { CodeIssue } from '@codeguardian/shared';
import { Logger } from '../utils/Logger';
import { AnalysisEngine } from '../analyzers/AnalysisEngine';

export class DiagnosticsProvider {
    private diagnosticCollection: vscode.DiagnosticCollection;
    private issuesMap = new Map<string, CodeIssue[]>();
    private analysisEngine: AnalysisEngine;
    private readonly issuesChanged = new vscode.EventEmitter<vscode.Uri>();
    /** Fires after a document's issues are updated (used to refresh the side panel). */
    readonly onDidChangeIssues = this.issuesChanged.event;

    constructor() {
        this.diagnosticCollection = vscode.languages.createDiagnosticCollection('codeguardian');
        this.analysisEngine = new AnalysisEngine();
    }

    getDiagnosticCollection(): vscode.DiagnosticCollection {
        return this.diagnosticCollection;
    }

    async analyzeDocument(document: vscode.TextDocument): Promise<void> {
        try {
            Logger.debug(`Analyzing document: ${document.uri.fsPath}`);
            
            const issues = await this.analysisEngine.analyzeDocument(document);
            this.issuesMap.set(document.uri.toString(), issues);
            
            const diagnostics = issues.map(issue => this.createDiagnostic(issue));
            this.diagnosticCollection.set(document.uri, diagnostics);
            this.issuesChanged.fire(document.uri);
            
            Logger.debug(`Found ${issues.length} issues in ${document.fileName}`);
        } catch (error) {
            Logger.error('Failed to analyze document', error);
        }
    }

    getIssuesForDocument(uri: vscode.Uri): CodeIssue[] {
        return this.issuesMap.get(uri.toString()) || [];
    }

    clearDocument(uri: vscode.Uri): void {
        this.issuesMap.delete(uri.toString());
        this.diagnosticCollection.delete(uri);
        this.issuesChanged.fire(uri);
    }

    /**
     * The issue under the cursor. Prefers an issue whose range contains the position
     * (most severe first); otherwise falls back to the first issue on the same line.
     */
    getIssueAtPosition(uri: vscode.Uri, position: vscode.Position): CodeIssue | undefined {
        return findIssueAtPosition(this.getIssuesForDocument(uri), position.line, position.character);
    }

    private createDiagnostic(issue: CodeIssue): vscode.Diagnostic {
        const range = new vscode.Range(
            new vscode.Position(issue.location.line, issue.location.column),
            new vscode.Position(
                issue.location.endLine ?? issue.location.line,
                issue.location.endColumn ?? issue.location.column + 1
            )
        );

        const diagnostic = new vscode.Diagnostic(
            range,
            issue.message,
            this.mapSeverity(issue.severity)
        );

        diagnostic.source = 'CodeGuardian AI';
        diagnostic.code = issue.issueCode;
        diagnostic.tags = this.getDiagnosticTags(issue.category);

        return diagnostic;
    }

    private mapSeverity(severity: string): vscode.DiagnosticSeverity {
        switch (severity) {
            case 'critical':
                return vscode.DiagnosticSeverity.Error;
            case 'high':
                return vscode.DiagnosticSeverity.Error;
            case 'medium':
                return vscode.DiagnosticSeverity.Warning;
            case 'low':
                return vscode.DiagnosticSeverity.Information;
            default:
                return vscode.DiagnosticSeverity.Warning;
        }
    }

    private getDiagnosticTags(category?: string): vscode.DiagnosticTag[] {
        const tags: vscode.DiagnosticTag[] = [];
        
        if (category === 'deprecated' || category === 'modern-javascript') {
            tags.push(vscode.DiagnosticTag.Deprecated);
        }
        
        return tags;
    }

    dispose(): void {
        this.issuesChanged.dispose();
        this.diagnosticCollection.dispose();
        this.analysisEngine.dispose();
        this.issuesMap.clear();
    }
}

const SEVERITY_RANK: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

export function sortBySeverity(issues: CodeIssue[]): CodeIssue[] {
    return [...issues].sort((a, b) =>
        (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9)
        || a.location.line - b.location.line
        || a.location.column - b.location.column);
}

/** Pure lookup used by getIssueAtPosition (0-based line/character). */
export function findIssueAtPosition(issues: CodeIssue[], line: number, character: number): CodeIssue | undefined {
    const containing = issues.filter(issue => {
        const startLine = issue.location.line;
        const endLine = issue.location.endLine ?? startLine;
        const startCol = issue.location.column;
        const endCol = issue.location.endColumn ?? startCol + 1;
        if (line < startLine || line > endLine) {
            return false;
        }
        if (line === startLine && character < startCol) {
            return false;
        }
        if (line === endLine && character > endCol) {
            return false;
        }
        return true;
    });
    if (containing.length > 0) {
        return sortBySeverity(containing)[0];
    }
    return sortBySeverity(issues.filter(issue => issue.location.line === line))[0];
}
