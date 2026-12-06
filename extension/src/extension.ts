import * as vscode from 'vscode';
import { CommandManager } from './commands/CommandManager';
import { DiagnosticsProvider } from './diagnostics/DiagnosticsProvider';
import { CodeGuardianWebviewProvider } from './webview/CodeGuardianWebviewProvider';
import { CodeGuardianCodeActionsProvider } from './codeActions/CodeGuardianCodeActionsProvider';
import { Logger } from './utils/Logger';
import { AIService } from './ai/AIService';
import { CodeGuardianAI } from './ai/CodeGuardianAI';
import { AIConfiguration } from './services/AIConfiguration';
import { FixReviewer, PROPOSED_FIX_SCHEME } from './fix/FixReviewer';
import { AIFeatureController } from './commands/AIFeatureController';
import { SessionTracker } from './services/SessionTracker';

let diagnosticsProvider: DiagnosticsProvider;
let commandManager: CommandManager;
let webviewProvider: CodeGuardianWebviewProvider;
let codeActionsProvider: CodeGuardianCodeActionsProvider;

export function activate(context: vscode.ExtensionContext) {
    Logger.info('CodeGuardian AI extension is activating...');

    try {
        // Initialize core components
        diagnosticsProvider = new DiagnosticsProvider();
        webviewProvider = new CodeGuardianWebviewProvider(context);

        // AI layer: settings + SecretStorage -> AIService -> feature logic
        const aiConfig = new AIConfiguration(context.secrets);
        const aiService = new AIService(aiConfig, { log: message => Logger.info(message) });
        const fixReviewer = new FixReviewer();
        const session = new SessionTracker(context.globalState);
        const aiFeatures = new AIFeatureController(
            diagnosticsProvider, webviewProvider, new CodeGuardianAI(aiService), aiConfig, fixReviewer, session);

        commandManager = new CommandManager(diagnosticsProvider, webviewProvider, aiFeatures, aiConfig);
        codeActionsProvider = new CodeGuardianCodeActionsProvider(diagnosticsProvider);

        context.subscriptions.push(
            aiConfig,
            fixReviewer,
            vscode.workspace.registerTextDocumentContentProvider(PROPOSED_FIX_SCHEME, fixReviewer),
            diagnosticsProvider.onDidChangeIssues(uri => {
                aiFeatures.recordIssues(uri.toString(), diagnosticsProvider.getIssuesForDocument(uri).length);
                void webviewProvider.refresh();
            }),
            session.onDidChange(() => void webviewProvider.refresh()),
            vscode.window.onDidChangeActiveTextEditor(() => void webviewProvider.refresh()),
            aiConfig.onDidChange(() => void webviewProvider.refresh()),
            vscode.workspace.onDidChangeConfiguration(e => {
                if (e.affectsConfiguration('codeguardian.ai')) {
                    void webviewProvider.refresh();
                }
            }),
            vscode.workspace.onDidCloseTextDocument(doc => diagnosticsProvider.clearDocument(doc.uri))
        );

        // Register diagnostics
        context.subscriptions.push(diagnosticsProvider.getDiagnosticCollection());

        // Register commands
        commandManager.registerCommands(context);

        // Register code actions provider
        const selector: vscode.DocumentSelector = [
            { scheme: 'file', language: 'javascript' },
            { scheme: 'file', language: 'typescript' },
            { scheme: 'file', language: 'javascriptreact' },
            { scheme: 'file', language: 'typescriptreact' }
        ];
        
        context.subscriptions.push(
            vscode.languages.registerCodeActionsProvider(
                selector,
                codeActionsProvider,
                { providedCodeActionKinds: CodeGuardianCodeActionsProvider.providedCodeActionKinds }
            )
        );

        // Register webview provider
        context.subscriptions.push(
            vscode.window.registerWebviewViewProvider(
                'codeguardian.panel',
                webviewProvider,
                { webviewOptions: { retainContextWhenHidden: true } }
            )
        );

        // Set up file watchers for real-time analysis
        setupFileWatchers(context);

        // Initialize workspace analysis if enabled
        const config = vscode.workspace.getConfiguration('codeguardian');
        if (config.get('analysis.enableRealTimeDiagnostics')) {
            analyzeActiveEditor();
        }

        Logger.info('CodeGuardian AI extension activated successfully');

        // Show welcome message on first activation (also points to API-key setup)
        if (context.globalState.get('codeguardian.firstActivation', true)) {
            showWelcomeMessage();
            context.globalState.update('codeguardian.firstActivation', false);
        }

    } catch (error) {
        Logger.error('Failed to activate CodeGuardian AI extension', error);
        vscode.window.showErrorMessage(`CodeGuardian AI failed to activate: ${error}`);
    }
}

export function deactivate() {
    Logger.info('CodeGuardian AI extension is deactivating...');
    
    if (diagnosticsProvider) {
        diagnosticsProvider.dispose();
    }
    
    if (commandManager) {
        commandManager.dispose();
    }
}

function setupFileWatchers(context: vscode.ExtensionContext) {
    // Watch for document changes
    const documentChangeDisposable = vscode.workspace.onDidChangeTextDocument(async (event) => {
        const config = vscode.workspace.getConfiguration('codeguardian');
        if (config.get('analysis.enableRealTimeDiagnostics') && isSupported(event.document)) {
            // Debounce analysis to avoid excessive calls
            const debounceMs = config.get('analysis.debounceMs', 1000);
            debounceAnalysis(event.document, debounceMs);
        }
    });

    // Watch for active editor changes
    const editorChangeDisposable = vscode.window.onDidChangeActiveTextEditor((editor) => {
        if (editor && isSupported(editor.document)) {
            analyzeDocument(editor.document);
        }
    });

    // Watch for file saves
    const saveDisposable = vscode.workspace.onDidSaveTextDocument(async (document) => {
        const config = vscode.workspace.getConfiguration('codeguardian');
        if (config.get('analysis.onSave') && isSupported(document)) {
            await analyzeDocument(document);
        }
    });

    context.subscriptions.push(documentChangeDisposable, editorChangeDisposable, saveDisposable);
}

let analysisTimeout: NodeJS.Timeout | undefined;

function debounceAnalysis(document: vscode.TextDocument, delay: number = 1000) {
    if (analysisTimeout) {
        clearTimeout(analysisTimeout);
    }
    
    analysisTimeout = setTimeout(() => {
        analyzeDocument(document);
    }, delay);
}

function analyzeActiveEditor() {
    const editor = vscode.window.activeTextEditor;
    if (editor && isSupported(editor.document)) {
        analyzeDocument(editor.document);
    }
}

async function analyzeDocument(document: vscode.TextDocument) {
    try {
        if (diagnosticsProvider) {
            await diagnosticsProvider.analyzeDocument(document);
        }
    } catch (error) {
        Logger.error('Failed to analyze document', error);
    }
}

function isSupported(document: vscode.TextDocument): boolean {
    const supportedLanguages = ['javascript', 'typescript', 'javascriptreact', 'typescriptreact'];
    return supportedLanguages.includes(document.languageId) && !document.uri.scheme.startsWith('git');
}

function showWelcomeMessage() {
    const message = 'Welcome to CodeGuardian AI! Choose an AI provider and add an API key to enable Explain, Fix and Generate Tests.';
    const openPanel = 'Open CodeGuardian';
    const configure = 'Choose AI Provider';

    vscode.window.showInformationMessage(message, openPanel, configure).then(selection => {
        if (selection === openPanel) {
            vscode.commands.executeCommand('codeguardian.openPanel');
        } else if (selection === configure) {
            vscode.commands.executeCommand('codeguardian.selectProvider');
        }
    });
}