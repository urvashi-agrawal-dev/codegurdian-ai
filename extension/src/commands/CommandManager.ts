import * as vscode from 'vscode';
import { DiagnosticsProvider } from '../diagnostics/DiagnosticsProvider';
import { CodeGuardianWebviewProvider } from '../webview/CodeGuardianWebviewProvider';
import { CodeIssue } from '@codeguardian/shared';
import { Logger } from '../utils/Logger';
import { AIFeatureController } from './AIFeatureController';
import { AIConfiguration } from '../services/AIConfiguration';

export class CommandManager {
    constructor(
        private diagnosticsProvider: DiagnosticsProvider,
        private webviewProvider: CodeGuardianWebviewProvider,
        private aiFeatures: AIFeatureController,
        private aiConfig: AIConfiguration
    ) {}

    registerCommands(context: vscode.ExtensionContext): void {
        const commands = [
            vscode.commands.registerCommand('codeguardian.analyzeCurrentFile', this.analyzeCurrentFile.bind(this)),
            vscode.commands.registerCommand('codeguardian.analyzeSelection', this.analyzeSelection.bind(this)),
            vscode.commands.registerCommand('codeguardian.explainIssue', this.explainIssue.bind(this)),
            vscode.commands.registerCommand('codeguardian.explainIssueAtPosition', this.explainIssueAtPosition.bind(this)),
            vscode.commands.registerCommand('codeguardian.fixWithAI', this.fixWithAI.bind(this)),
            vscode.commands.registerCommand('codeguardian.fixIssueAtPosition', this.fixIssueAtPosition.bind(this)),
            vscode.commands.registerCommand('codeguardian.generateTests', this.generateTests.bind(this)),
            vscode.commands.registerCommand('codeguardian.generateTestsAtPosition', this.generateTestsAtPosition.bind(this)),
            vscode.commands.registerCommand('codeguardian.openPanel', this.openPanel.bind(this)),
            vscode.commands.registerCommand('codeguardian.analyzeWorkspace', this.analyzeWorkspace.bind(this)),
            vscode.commands.registerCommand('codeguardian.applyFix', (fixId: number) => this.aiFeatures.applyFix(fixId)),
            vscode.commands.registerCommand('codeguardian.saveGeneratedTests', () => this.aiFeatures.saveTests()),
            vscode.commands.registerCommand('codeguardian.setApiKey', () => this.aiConfig.promptAndStoreApiKey()),
            vscode.commands.registerCommand('codeguardian.clearApiKey', () => this.aiConfig.clearApiKey()),
            vscode.commands.registerCommand('codeguardian.selectProvider', () => this.aiConfig.selectProvider()),
            vscode.commands.registerCommand('codeguardian.testConnection', () => this.aiFeatures.testConnection()),
            vscode.commands.registerCommand('codeguardian.generateDocs', (uri?: unknown) =>
                this.aiFeatures.generateDocs(uri instanceof vscode.Uri ? uri : undefined)),
            vscode.commands.registerCommand('codeguardian.showSessionSummary', () => this.aiFeatures.showSessionSummary())
        ];

        commands.forEach(command => context.subscriptions.push(command));
        Logger.info('CodeGuardian commands registered successfully');
    }

    private async analyzeCurrentFile(): Promise<void> {
        try {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                vscode.window.showWarningMessage('No active editor found');
                return;
            }

            const document = editor.document;
            if (!this.isSupportedLanguage(document.languageId)) {
                vscode.window.showWarningMessage(`Language ${document.languageId} is not currently supported`);
                return;
            }

            vscode.window.showInformationMessage('Analyzing current file...');
            Logger.info(`Analyzing file: ${document.fileName}`);

            await this.diagnosticsProvider.analyzeDocument(document);
            
            const issues = this.diagnosticsProvider.getIssuesForDocument(document.uri);
            const message = `Analysis complete. Found ${issues.length} issue(s) in ${document.fileName}`;
            
            if (issues.length > 0) {
                const viewIssues = 'View Issues';
                const result = await vscode.window.showInformationMessage(message, viewIssues);
                if (result === viewIssues) {
                    this.openPanel();
                }
            } else {
                vscode.window.showInformationMessage(message);
            }
        } catch (error) {
            Logger.error('Failed to analyze current file', error);
            vscode.window.showErrorMessage(`Failed to analyze file: ${error}`);
        }
    }

    private async analyzeSelection(): Promise<void> {
        try {
            const editor = vscode.window.activeTextEditor;
            if (!editor) {
                vscode.window.showWarningMessage('No active editor found');
                return;
            }
            const selection = editor.selection;
            if (selection.isEmpty) {
                vscode.window.showWarningMessage('No code selected');
                return;
            }
            const document = editor.document;
            if (!this.isSupportedLanguage(document.languageId)) {
                vscode.window.showWarningMessage(`Language ${document.languageId} is not currently supported`);
                return;
            }

            await this.diagnosticsProvider.analyzeDocument(document);
            const inSelection = this.diagnosticsProvider.getIssuesForDocument(document.uri)
                .filter(issue => issue.location.line >= selection.start.line && issue.location.line <= selection.end.line);
            const message = `Found ${inSelection.length} issue(s) in the selected lines.`;
            const choice = inSelection.length > 0
                ? await vscode.window.showInformationMessage(message, 'Explain First Issue', 'Open Panel')
                : await vscode.window.showInformationMessage(message);
            if (choice === 'Explain First Issue') {
                await this.aiFeatures.explain({ document, issue: inSelection[0] });
            } else if (choice === 'Open Panel') {
                await this.openPanel();
            }
        } catch (error) {
            Logger.error('Failed to analyze selection', error);
            vscode.window.showErrorMessage(`Failed to analyze selection: ${error}`);
        }
    }

    private async explainIssue(): Promise<void> {
        await this.aiFeatures.explain();
    }

    private async fixWithAI(): Promise<void> {
        await this.aiFeatures.fix();
    }

    private async generateTests(uri?: vscode.Uri): Promise<void> {
        // From the explorer context menu VS Code passes the file URI; from the editor it passes nothing.
        await this.aiFeatures.generateTests(uri instanceof vscode.Uri ? uri : undefined);
    }

    private async openPanel(): Promise<void> {
        try {
            await vscode.commands.executeCommand('workbench.view.extension.codeguardian');
            await this.webviewProvider.reveal();
        } catch (error) {
            Logger.error('Failed to open CodeGuardian panel', error);
            vscode.window.showErrorMessage('Failed to open CodeGuardian panel');
        }
    }

    private async analyzeWorkspace(): Promise<void> {
        try {
            const workspaceFolders = vscode.workspace.workspaceFolders;
            if (!workspaceFolders || workspaceFolders.length === 0) {
                vscode.window.showWarningMessage('No workspace folder found');
                return;
            }

            const config = vscode.workspace.getConfiguration('codeguardian');
            const maxFiles = config.get('analysis.maxFilesAnalyzed', 100);

            vscode.window.showInformationMessage('Starting workspace analysis...');
            Logger.info('Starting workspace analysis');

            const files = await vscode.workspace.findFiles(
                '**/*.{js,ts,jsx,tsx}',
                '**/{node_modules,dist,build,out}/**',
                maxFiles
            );

            let totalIssues = 0;
            let analyzedFiles = 0;

            const progress = await vscode.window.withProgress({
                location: vscode.ProgressLocation.Notification,
                title: 'Analyzing workspace...',
                cancellable: true
            }, async (progress, token) => {
                for (let i = 0; i < files.length; i++) {
                    if (token.isCancellationRequested) {
                        break;
                    }

                    const file = files[i];
                    try {
                        const document = await vscode.workspace.openTextDocument(file);
                        await this.diagnosticsProvider.analyzeDocument(document);
                        
                        const issues = this.diagnosticsProvider.getIssuesForDocument(file);
                        totalIssues += issues.length;
                        analyzedFiles++;

                        progress.report({
                            increment: (100 / files.length),
                            message: `Analyzed ${analyzedFiles}/${files.length} files (${totalIssues} issues found)`
                        });
                    } catch (error) {
                        Logger.warn(`Failed to analyze ${file.fsPath}`, error);
                    }
                }
            });

            const message = `Workspace analysis complete. Analyzed ${analyzedFiles} files and found ${totalIssues} issues.`;
            const viewReport = 'View Report';
            const result = await vscode.window.showInformationMessage(message, viewReport);
            
            if (result === viewReport) {
                this.openPanel();
            }

            Logger.info(`Workspace analysis complete: ${analyzedFiles} files, ${totalIssues} issues`);
        } catch (error) {
            Logger.error('Failed to analyze workspace', error);
            vscode.window.showErrorMessage(`Workspace analysis failed: ${error}`);
        }
    }

    private async explainIssueAtPosition(uri: vscode.Uri, _position: vscode.Position, issue: CodeIssue): Promise<void> {
        const document = await vscode.workspace.openTextDocument(uri);
        await this.aiFeatures.explain({ document, issue });
    }

    private async fixIssueAtPosition(uri: vscode.Uri, _position: vscode.Position, issue: CodeIssue): Promise<void> {
        const document = await vscode.workspace.openTextDocument(uri);
        await this.aiFeatures.fix({ document, issue });
    }

    private async generateTestsAtPosition(uri: vscode.Uri, position: vscode.Position): Promise<void> {
        await this.aiFeatures.generateTests(uri, position);
    }

    private isSupportedLanguage(languageId: string): boolean {
        const supportedLanguages = ['javascript', 'typescript', 'javascriptreact', 'typescriptreact'];
        return supportedLanguages.includes(languageId);
    }

    dispose(): void {
        // Command disposables are automatically handled by VS Code
        Logger.info('CommandManager disposed');
    }
}