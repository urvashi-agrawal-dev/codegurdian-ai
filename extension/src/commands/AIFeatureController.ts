import * as vscode from 'vscode';
import * as path from 'path';
import { CodeIssue } from '@codeguardian/shared';
import { CodeGuardianAI } from '../ai/CodeGuardianAI';
import { AIServiceError } from '../ai/types';
import { CodeWindow, GeneratedTests, IssueRequestContext, IssueSummary, TestFramework, TestGenerationContext } from '../ai/featureTypes';
import {
    buildCodeWindow, detectTestFramework, expandWindow, extractImportLines, findEnclosingFunction,
    listFunctions, splitLines, testFileFor
} from '../context/codeContext';
import { StaleFixError } from '../fix/fixEdit';
import { FixReviewer } from '../fix/FixReviewer';
import { DiagnosticsProvider, sortBySeverity } from '../diagnostics/DiagnosticsProvider';
import { CodeGuardianWebviewProvider } from '../webview/CodeGuardianWebviewProvider';
import { PanelInfo, PanelMessage } from '../webview/panelState';
import { AIConfiguration } from '../services/AIConfiguration';
import { Logger } from '../utils/Logger';
import { ContextCollector } from '../context/ContextCollector';
import { SessionTracker } from '../services/SessionTracker';

const SUPPORTED_LANGUAGES = ['javascript', 'typescript', 'javascriptreact', 'typescriptreact'];
const WINDOW_RADIUS = 15;
const MAX_ENCLOSING_LINES = 80;
const MAX_TEST_TARGET_CHARS = 12000;

interface IssueTarget {
    document: vscode.TextDocument;
    issue: CodeIssue;
}

interface LastTests {
    sourceUri: vscode.Uri;
    testPath: string;
    languageId: string;
    tests: GeneratedTests;
}

/** Convert a diagnostic from any source (e.g. VS Code's own TypeScript checker) into a CodeIssue. */
export function issueFromDiagnostic(uri: vscode.Uri, diagnostic: vscode.Diagnostic): CodeIssue {
    const severity: CodeIssue['severity'] =
        diagnostic.severity === vscode.DiagnosticSeverity.Error ? 'high'
            : diagnostic.severity === vscode.DiagnosticSeverity.Warning ? 'medium' : 'low';
    const code = typeof diagnostic.code === 'object' ? diagnostic.code?.value : diagnostic.code;
    return {
        id: `vscode-${uri.toString()}-${diagnostic.range.start.line}-${diagnostic.range.start.character}`,
        severity,
        message: diagnostic.message,
        source: diagnostic.source ?? 'vscode',
        location: {
            file: uri.fsPath,
            line: diagnostic.range.start.line,
            column: diagnostic.range.start.character,
            endLine: diagnostic.range.end.line,
            endColumn: diagnostic.range.end.character
        },
        issueCode: code !== undefined ? String(code) : undefined
    };
}

/**
 * Implements Explain, Fix and Generate Tests on top of the AI service, with
 * loading / success / error states in the side panel and notifications.
 */
export class AIFeatureController {
    private lastTests: LastTests | undefined;
    private lastIssueOrder: CodeIssue[] = [];
    private lastIssueUri: vscode.Uri | undefined;
    /** What each pending fix/doc proposal was for, used for the session summary. */
    private readonly proposalInfo = new Map<number, { file: string; line: number; detail: string }>();

    constructor(
        private readonly diagnostics: DiagnosticsProvider,
        private readonly panel: CodeGuardianWebviewProvider,
        private readonly ai: CodeGuardianAI,
        private readonly aiConfig: AIConfiguration,
        private readonly fixReviewer: FixReviewer,
        private readonly session: SessionTracker = new SessionTracker(),
        private readonly contextCollector: ContextCollector = new ContextCollector()
    ) {
        panel.setInfoProvider(() => this.getPanelInfo());
        panel.setMessageHandler(message => void this.handlePanelMessage(message));
    }

    // ---------------------------------------------------------------- Explain

    async explain(target?: IssueTarget): Promise<void> {
        const resolved = target ?? await this.pickIssue('Explain which issue?');
        if (!resolved) {
            return;
        }
        const context = await this.buildIssueContext(resolved.document, resolved.issue);
        await this.runAI('Explaining the issue…', resolved.issue.message, async signal => {
            const { result, model } = await this.ai.explainIssue(context, signal);
            this.session.record('explanation', { file: context.filePath, line: context.issue.line, detail: context.issue.message });
            this.panel.setState({ kind: 'explanation', file: context.filePath, issue: context.issue, explanation: result, model });
        });
    }

    // -------------------------------------------------------------------- Fix

    async fix(target?: IssueTarget): Promise<void> {
        const resolved = target ?? await this.pickIssue('Fix which issue?');
        if (!resolved) {
            return;
        }
        const { document, issue } = resolved;
        const context = await this.buildIssueContext(document, issue, true);
        await this.runAI('Generating a fix…', issue.message, async signal => {
            const { result, model } = await this.ai.generateFix(context, signal, this.session.feedbackHint());
            let pending;
            try {
                pending = this.fixReviewer.propose(document, context.window, result);
            } catch (error) {
                if (error instanceof StaleFixError) {
                    this.panel.setState({ kind: 'error', title: 'Fix not shown', message: error.message });
                    return;
                }
                throw error;
            }
            this.session.record('fixProposed', { file: context.filePath, line: context.issue.line, detail: issue.message });
            this.proposalInfo.set(pending.id, { file: context.filePath, line: result.startLine, detail: `${issue.message} → ${result.description}` });
            this.panel.setState({
                kind: 'fix', file: context.filePath, issue: context.issue, fix: result, model,
                original: pending.edit.originalText, fixId: pending.id, status: 'pending'
            });
            await this.reviewProposal(pending.id, `CodeGuardian suggests changing lines ${result.startLine}–${result.endLine}: ${result.description}`);
        });
    }

    /** Open the diff and ask (non-blocking) for approval; the panel offers the same buttons. */
    private async reviewProposal(id: number, message: string): Promise<void> {
        const pending = this.fixReviewer.getPending();
        if (!pending || pending.id !== id) {
            return;
        }
        await this.fixReviewer.showDiff(pending);
        void vscode.window.showInformationMessage(message, 'Apply Fix', 'Reject').then(choice => {
            if (choice === 'Apply Fix') {
                void this.applyFix(id);
            } else if (choice === 'Reject') {
                this.rejectFix(id);
            }
        });
    }

    // ---------------------------------------------------- Generate documentation

    async generateDocs(uri?: vscode.Uri, position?: vscode.Position): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        const document = uri ? await vscode.workspace.openTextDocument(uri) : editor?.document;
        if (!document || !SUPPORTED_LANGUAGES.includes(document.languageId)) {
            vscode.window.showWarningMessage('CodeGuardian: open a JavaScript or TypeScript file to generate documentation.');
            return;
        }
        const text = document.getText();
        const line0 = position?.line ?? editor?.selection.active.line ?? 0;
        let fn = findEnclosingFunction(text, document.fileName, line0);
        if (!fn) {
            const functions = listFunctions(text, document.fileName);
            const picked = functions.length === 0 ? undefined : await vscode.window.showQuickPick(
                functions.map(f => ({ label: f.name, description: `line ${f.startLine}`, fn: f })),
                { title: 'Document which function or class?' });
            if (!picked) {
                if (functions.length === 0) {
                    vscode.window.showWarningMessage('CodeGuardian: no functions or classes found in this file.');
                }
                return;
            }
            fn = picked.fn;
        }
        const lines = splitLines(text);
        const firstLine = lines[fn.startLine - 1] ?? '';
        if (fn.startLine >= 2 && lines[fn.startLine - 2].trim().endsWith('*/')) {
            vscode.window.showInformationMessage(`CodeGuardian: ${fn.name} already has a documentation comment.`);
            return;
        }
        if (fn.code.length > MAX_TEST_TARGET_CHARS) {
            vscode.window.showWarningMessage('CodeGuardian: that function is too large to document in one request.');
            return;
        }
        const target = fn;
        const filePath = vscode.workspace.asRelativePath(document.uri);
        await this.runAI('Writing documentation…', target.name, async signal => {
            const { result, model } = await this.ai.generateDocs({
                filePath, languageId: document.languageId, targetName: target.name, targetCode: target.code,
                indent: /^\s*/.exec(firstLine)?.[0] ?? ''
            }, signal);
            const suggestion = {
                description: `Add a documentation comment for ${target.name}`,
                startLine: target.startLine,
                endLine: target.startLine,
                replacement: `${result.docComment}\n${firstLine}`,
                confidence: 1
            };
            const window = { startLine: target.startLine, lines: [firstLine] };
            const pending = this.fixReviewer.propose(document, window, suggestion);
            this.session.record('docsGenerated', { file: filePath, line: target.startLine, detail: target.name });
            this.proposalInfo.set(pending.id, { file: filePath, line: target.startLine, detail: `Documentation for ${target.name}` });
            this.panel.setState({
                kind: 'fix', file: filePath, model, fixId: pending.id, status: 'pending', fix: suggestion,
                original: firstLine,
                issue: { message: `Documentation for ${target.name}`, source: 'codeguardian-docs', severity: 'low', line: target.startLine, column: 1 }
            });
            await this.reviewProposal(pending.id, `CodeGuardian wrote a documentation comment for ${target.name}. Review the diff.`);
        });
    }

    async showSessionSummary(): Promise<void> {
        const doc = await vscode.workspace.openTextDocument({ language: 'markdown', content: this.session.summaryMarkdown() });
        await vscode.window.showTextDocument(doc, { preview: true });
    }

    recordIssues(file: string, count: number): void {
        this.session.recordIssues(file, count);
    }

    async applyFix(fixId: number): Promise<void> {
        const state = this.panel.getState();
        const decision = await this.fixReviewer.apply(fixId);
        if (state.kind === 'fix' && state.fixId === fixId) {
            this.panel.setState({ ...state, status: decision });
        }
        const info = this.proposalInfo.get(fixId);
        if (decision === 'applied') {
            this.session.record('fixApplied', info);
            vscode.window.showInformationMessage('CodeGuardian: fix applied. Use Undo to revert it.');
            const editor = vscode.window.activeTextEditor;
            if (editor) {
                await this.diagnostics.analyzeDocument(editor.document);
            }
        } else if (decision === 'stale') {
            vscode.window.showWarningMessage('CodeGuardian: the file changed after the fix was generated, so it was not applied. Request a new fix.');
        } else if (decision === 'failed') {
            vscode.window.showErrorMessage('CodeGuardian: VS Code could not apply the fix. The file was not changed.');
        }
    }

    rejectFix(fixId: number): void {
        if (this.fixReviewer.getPending()?.id === fixId) {
            this.session.record('fixRejected', this.proposalInfo.get(fixId));
        }
        this.fixReviewer.reject(fixId);
        const state = this.panel.getState();
        if (state.kind === 'fix' && state.fixId === fixId && state.status === 'pending') {
            this.panel.setState({ ...state, status: 'rejected' });
        }
    }

    // ---------------------------------------------------------- Generate tests

    async generateTests(uri?: vscode.Uri, position?: vscode.Position): Promise<void> {
        const editor = vscode.window.activeTextEditor;
        const document = uri ? await vscode.workspace.openTextDocument(uri) : editor?.document;
        if (!document || !SUPPORTED_LANGUAGES.includes(document.languageId)) {
            vscode.window.showWarningMessage('CodeGuardian: open a JavaScript or TypeScript file to generate tests.');
            return;
        }

        const text = document.getText();
        let targetName: string;
        let targetCode: string;
        let exported = false;

        const selection = editor && editor.document === document ? editor.selection : undefined;
        if (!position && selection && !selection.isEmpty) {
            targetName = 'the selected code';
            targetCode = document.getText(selection);
        } else {
            const line0 = position?.line ?? selection?.active.line ?? 0;
            let fn = findEnclosingFunction(text, document.fileName, line0);
            if (!fn) {
                const functions = listFunctions(text, document.fileName).filter(f => f.kind !== 'class');
                if (functions.length === 0) {
                    vscode.window.showWarningMessage('CodeGuardian: no functions found. Select the code you want tests for.');
                    return;
                }
                const picked = await vscode.window.showQuickPick(
                    functions.map(f => ({ label: f.name, description: `line ${f.startLine}${f.exported ? ' · exported' : ''}`, fn: f })),
                    { title: 'Generate tests for which function?' });
                if (!picked) {
                    return;
                }
                fn = picked.fn;
            }
            targetName = fn.name;
            targetCode = fn.code;
            exported = fn.exported;
        }
        if (targetCode.length > MAX_TEST_TARGET_CHARS) {
            vscode.window.showWarningMessage('CodeGuardian: that code is too large for one test request. Select a single function.');
            return;
        }

        const framework = await this.resolveTestFramework(document.uri);
        const { testPath, moduleSpecifier } = testFileFor(document.uri.fsPath);
        const context: TestGenerationContext = {
            filePath: vscode.workspace.asRelativePath(document.uri),
            languageId: document.languageId,
            framework,
            targetName,
            targetCode,
            exported,
            imports: this.allowContext() ? extractImportLines(text) : undefined,
            suggestedTestPath: `./${path.basename(testPath)}`,
            moduleSpecifier
        };

        await this.runAI('Generating tests…', `${targetName} (${framework})`, async signal => {
            const { result, model } = await this.ai.generateTests(context, signal);
            this.lastTests = { sourceUri: document.uri, testPath, languageId: document.languageId, tests: result };
            this.session.record('testsGenerated', { file: context.filePath, detail: targetName });
            this.panel.setState({ kind: 'tests', file: context.filePath, targetName, tests: result, model, framework });
            // Show the code in an unsaved editor so the developer can read and edit it before saving.
            const preview = await vscode.workspace.openTextDocument({ language: document.languageId, content: result.testCode });
            await vscode.window.showTextDocument(preview, { viewColumn: vscode.ViewColumn.Beside, preview: true });
            const choice = await vscode.window.showInformationMessage(
                `CodeGuardian generated ${result.testCases.length} test case(s) for ${targetName}. Review them, then save.`,
                'Save Test File…');
            if (choice) {
                await this.saveTests();
            }
        });
    }

    /** Save generated tests only where the developer chooses in the save dialog. */
    async saveTests(): Promise<void> {
        const last = this.lastTests;
        if (!last) {
            vscode.window.showWarningMessage('CodeGuardian: no generated tests to save.');
            return;
        }
        const target = await vscode.window.showSaveDialog({
            defaultUri: vscode.Uri.file(last.testPath),
            title: 'Save generated tests',
            filters: { 'Test files': [path.extname(last.testPath).slice(1) || 'js'] }
        });
        if (!target) {
            return;
        }
        await vscode.workspace.fs.writeFile(target, Buffer.from(last.tests.testCode, 'utf8'));
        this.session.record('testsSaved', { file: vscode.workspace.asRelativePath(target) });
        const state = this.panel.getState();
        if (state.kind === 'tests') {
            this.panel.setState({ ...state, savedPath: vscode.workspace.asRelativePath(target) });
        }
        await vscode.window.showTextDocument(target);
        vscode.window.showInformationMessage(`CodeGuardian: tests saved to ${vscode.workspace.asRelativePath(target)}. They have not been run yet.`);
    }

    // ------------------------------------------------------------------ Panel

    async handlePanelMessage(message: PanelMessage): Promise<void> {
        switch (message.type) {
            case 'explainIssue':
            case 'fixIssue':
            case 'revealIssue': {
                const target = await this.targetFromPanelIndex(message.index);
                if (!target) {
                    return;
                }
                if (message.type === 'revealIssue') {
                    await this.reveal(target);
                } else if (message.type === 'explainIssue') {
                    await this.explain(target);
                } else {
                    await this.fix(target);
                }
                return;
            }
            case 'generateTests': return this.generateTests();
            case 'generateDocs': return this.generateDocs();
            case 'showSummary': return this.showSessionSummary();
            case 'rateHelpful':
            case 'rateNotHelpful': {
                const state = this.panel.getState();
                if (state.kind === 'explanation' && !state.rated) {
                    const helpful = message.type === 'rateHelpful';
                    this.session.record(helpful ? 'explanationHelpful' : 'explanationNotHelpful', { file: state.file, line: state.issue.line });
                    this.panel.setState({ ...state, rated: helpful ? 'helpful' : 'notHelpful' });
                }
                return;
            }
            case 'analyzeFile': return void vscode.commands.executeCommand('codeguardian.analyzeCurrentFile');
            case 'applyFix': return this.applyFix(message.fixId);
            case 'rejectFix': return this.rejectFix(message.fixId);
            case 'showDiff': {
                const pending = this.fixReviewer.getPending();
                if (pending) {
                    await this.fixReviewer.showDiff(pending);
                }
                return;
            }
            case 'saveTests': return this.saveTests();
            case 'setApiKey': await this.aiConfig.promptAndStoreApiKey(); return void this.panel.refresh();
            case 'selectProvider': await this.aiConfig.selectProvider(); return void this.panel.refresh();
            case 'openSettings': return void vscode.commands.executeCommand('workbench.action.openSettings', 'codeguardian');
        }
    }

    async getPanelInfo(): Promise<PanelInfo> {
        const settings = this.aiConfig.getSettings();
        const preset = this.aiConfig.getPreset();
        const editor = this.currentEditor();
        let issues: CodeIssue[] = [];
        if (editor) {
            issues = sortBySeverity(this.diagnostics.getIssuesForDocument(editor.document.uri));
            this.lastIssueOrder = issues;
            this.lastIssueUri = editor.document.uri;
        }
        return {
            providerLabel: preset.label,
            model: settings.model?.trim() || preset.defaultModel || '(not set)',
            keySource: await this.aiConfig.describeKeySource(preset),
            activeFile: editor ? vscode.workspace.asRelativePath(editor.document.uri) : undefined,
            session: {
                explanations: this.session.count('explanation'),
                fixesApplied: this.session.count('fixApplied'),
                fixesRejected: this.session.count('fixRejected'),
                testsGenerated: this.session.count('testsGenerated'),
                docsGenerated: this.session.count('docsGenerated'),
                acceptanceRate: this.session.fixAcceptanceRate()
            },
            issues: issues.slice(0, 200).map((issue, index) => ({
                index,
                line: issue.location.line + 1,
                message: issue.message,
                severity: issue.severity,
                source: issue.source
            }))
        };
    }

    // ---------------------------------------------------------------- Helpers

    private currentEditor(): vscode.TextEditor | undefined {
        const editor = vscode.window.activeTextEditor ?? vscode.window.visibleTextEditors.find(e => SUPPORTED_LANGUAGES.includes(e.document.languageId));
        return editor && SUPPORTED_LANGUAGES.includes(editor.document.languageId) && editor.document.uri.scheme === 'file' ? editor : undefined;
    }

    private async targetFromPanelIndex(index: number): Promise<IssueTarget | undefined> {
        const issue = this.lastIssueOrder[index];
        if (!issue || !this.lastIssueUri) {
            vscode.window.showWarningMessage('CodeGuardian: that issue is no longer available. Re-analyze the file.');
            return undefined;
        }
        const document = await vscode.workspace.openTextDocument(this.lastIssueUri);
        return { document, issue };
    }

    private async reveal(target: IssueTarget): Promise<void> {
        const editor = await vscode.window.showTextDocument(target.document, { preserveFocus: false });
        const position = new vscode.Position(target.issue.location.line, target.issue.location.column);
        editor.selection = new vscode.Selection(position, position);
        editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenter);
    }

    /** Issue under the cursor; otherwise let the developer choose from the file's issues. */
    private async pickIssue(title: string): Promise<IssueTarget | undefined> {
        const editor = this.currentEditor();
        if (!editor) {
            vscode.window.showWarningMessage('CodeGuardian: open a JavaScript or TypeScript file first.');
            return undefined;
        }
        const document = editor.document;
        const position = editor.selection.active;

        const atCursor = this.diagnostics.getIssueAtPosition(document.uri, position);
        if (atCursor) {
            return { document, issue: atCursor };
        }
        const otherDiagnostics = vscode.languages.getDiagnostics(document.uri)
            .filter(d => d.source !== 'CodeGuardian AI');
        const otherAtCursor = otherDiagnostics.find(d => d.range.contains(position))
            ?? otherDiagnostics.find(d => d.range.start.line === position.line);
        if (otherAtCursor) {
            return { document, issue: issueFromDiagnostic(document.uri, otherAtCursor) };
        }

        const all = [
            ...sortBySeverity(this.diagnostics.getIssuesForDocument(document.uri)),
            ...otherDiagnostics.map(d => issueFromDiagnostic(document.uri, d))
        ];
        if (all.length === 0) {
            vscode.window.showInformationMessage('CodeGuardian: no issues found in this file. Run "CodeGuardian: Analyze Current File" first.');
            return undefined;
        }
        const picked = await vscode.window.showQuickPick(all.map(issue => ({
            label: `Line ${issue.location.line + 1}: ${issue.message}`,
            description: `${issue.severity} · ${issue.source}`,
            issue
        })), { title, matchOnDescription: true });
        return picked ? { document, issue: picked.issue } : undefined;
    }

    private allowContext(): boolean {
        return vscode.workspace.getConfiguration('codeguardian').get<boolean>('privacy.allowRepositoryContext', true);
    }

    async buildIssueContext(document: vscode.TextDocument, issue: CodeIssue, forFix = false): Promise<IssueRequestContext> {
        const text = document.getText();
        let window: CodeWindow = buildCodeWindow(text, issue.location.line, WINDOW_RADIUS);
        const issueEndLine = (issue.location.endLine ?? issue.location.line) + 1;
        window = expandWindow(text, window, issue.location.line + 1, issueEndLine);

        let enclosingSymbol: string | undefined;
        const fn = findEnclosingFunction(text, document.fileName, issue.location.line);
        if (fn && fn.endLine - fn.startLine + 1 <= MAX_ENCLOSING_LINES) {
            if (forFix) {
                // Let the fix touch the whole function when it is small enough.
                window = expandWindow(text, window, fn.startLine, fn.endLine);
            } else if (fn.startLine < window.startLine || fn.endLine > window.startLine + window.lines.length - 1) {
                enclosingSymbol = fn.code;
            }
        }

        const summary: IssueSummary = {
            message: issue.message,
            source: issue.source,
            code: issue.issueCode,
            severity: issue.severity,
            line: issue.location.line + 1,
            column: issue.location.column + 1
        };
        const allow = this.allowContext();
        let relatedFiles: string[] | undefined;
        if (allow) {
            try {
                relatedFiles = (await this.contextCollector.collectContext(document, undefined, issue)).relevantContext.slice(0, 3);
            } catch (error) {
                Logger.warn('Could not collect related files for the AI prompt', error);
            }
        }
        return {
            filePath: vscode.workspace.asRelativePath(document.uri),
            languageId: document.languageId,
            issue: summary,
            window,
            imports: allow ? extractImportLines(text) : undefined,
            enclosingSymbol: allow ? enclosingSymbol : undefined,
            relatedFiles
        };
    }

    private async resolveTestFramework(uri: vscode.Uri): Promise<TestFramework> {
        const configured = vscode.workspace.getConfiguration('codeguardian').get<string>('tests.framework', 'auto');
        if (configured && configured !== 'auto') {
            return configured as TestFramework;
        }
        const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
        let dir = path.dirname(uri.fsPath);
        for (;;) {
            try {
                const bytes = await vscode.workspace.fs.readFile(vscode.Uri.file(path.join(dir, 'package.json')));
                return detectTestFramework(Buffer.from(bytes).toString('utf8'));
            } catch {
                // keep walking up
            }
            const parent = path.dirname(dir);
            if (parent === dir || (root && !parent.startsWith(root))) {
                return 'vitest';
            }
            dir = parent;
        }
    }

    /** Shared loading / cancellation / error handling for every AI call. */
    private async runAI(title: string, detail: string, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
        this.panel.setState({ kind: 'loading', title, detail });
        void this.panel.reveal();
        const controller = new AbortController();
        try {
            await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: `CodeGuardian: ${title}`,
                cancellable: true
            }, async (_progress, token) => {
                token.onCancellationRequested(() => controller.abort());
                await work(controller.signal);
            });
        } catch (error) {
            this.showError(title, error);
        }
    }

    private showError(title: string, error: unknown): void {
        const aiError = error instanceof AIServiceError ? error : undefined;
        if (aiError?.code === 'CANCELLED') {
            this.panel.setState({ kind: 'idle' });
            return;
        }
        const message = aiError?.message ?? (error instanceof Error ? error.message : String(error));
        Logger.error(`${title} failed`, aiError ? `${aiError.code}: ${aiError.message}` : error);
        this.session.record('aiError', { detail: aiError?.code ?? 'UNKNOWN' });
        this.panel.setState({ kind: 'error', title: `${title.replace('…', '')} failed`, message, code: aiError?.code });

        const keyProblem = aiError?.code === 'MISSING_API_KEY' || aiError?.code === 'AUTHENTICATION';
        const actions = keyProblem ? ['Set API Key', 'Choose Provider'] : ['Show Log'];
        void vscode.window.showErrorMessage(`CodeGuardian: ${message}`, ...actions).then(choice => {
            if (choice === 'Set API Key') {
                void this.aiConfig.promptAndStoreApiKey();
            } else if (choice === 'Choose Provider') {
                void this.aiConfig.selectProvider();
            } else if (choice === 'Show Log') {
                Logger.show();
            }
        });
    }

    async testConnection(): Promise<void> {
        await this.runAI('Testing the AI connection…', this.aiConfig.getPreset().label, async signal => {
            const document = splitLines('const total = items.reduce((sum, x) => sum + x.price, 0)');
            const { model } = await this.ai.explainIssue({
                filePath: 'example.js',
                languageId: 'javascript',
                issue: { message: "'items' is not defined.", source: 'eslint', code: 'no-undef', severity: 'high', line: 1, column: 15 },
                window: { startLine: 1, lines: document }
            }, signal);
            this.panel.setState({ kind: 'idle' });
            vscode.window.showInformationMessage(`CodeGuardian: connected to ${this.aiConfig.getPreset().label} (model ${model}).`);
        });
    }
}
