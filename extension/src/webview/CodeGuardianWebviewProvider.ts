import * as vscode from 'vscode';
import * as crypto from 'crypto';
import { Logger } from '../utils/Logger';
import { PanelInfo, PanelMessage, PanelState, parsePanelMessage } from './panelState';
import { renderPanel } from './panelHtml';

/**
 * Side-panel view for CodeGuardian. It renders a state (idle / loading /
 * explanation / fix / tests / error) plus the active file's issues. All AI text
 * is HTML-escaped before rendering, and a strict Content Security Policy is set.
 */
export class CodeGuardianWebviewProvider implements vscode.WebviewViewProvider {
    public static readonly viewType = 'codeguardian.panel';
    private view?: vscode.WebviewView;
    private state: PanelState = { kind: 'idle' };
    private infoProvider: () => Promise<PanelInfo> = async () => ({ providerLabel: '', model: '', keySource: '', issues: [] });
    private messageHandler: (message: PanelMessage) => void = () => undefined;

    constructor(private readonly extensionContext: vscode.ExtensionContext) {}

    setInfoProvider(provider: () => Promise<PanelInfo>): void {
        this.infoProvider = provider;
    }

    setMessageHandler(handler: (message: PanelMessage) => void): void {
        this.messageHandler = handler;
    }

    resolveWebviewView(webviewView: vscode.WebviewView): void {
        this.view = webviewView;
        webviewView.webview.options = { enableScripts: true, localResourceRoots: [] };
        webviewView.webview.onDidReceiveMessage(raw => {
            const message = parsePanelMessage(raw);
            if (!message) {
                Logger.warn('Ignored invalid message from CodeGuardian panel');
                return;
            }
            if (message.type === 'dismiss') {
                this.setState({ kind: 'idle' });
                return;
            }
            this.messageHandler(message);
        }, undefined, this.extensionContext.subscriptions);
        webviewView.onDidChangeVisibility(() => {
            if (webviewView.visible) {
                void this.refresh();
            }
        });
        void this.refresh();
        Logger.info('CodeGuardian webview initialized');
    }

    getState(): PanelState {
        return this.state;
    }

    setState(state: PanelState): void {
        this.state = state;
        void this.refresh();
    }

    async reveal(): Promise<void> {
        try {
            await vscode.commands.executeCommand('codeguardian.panel.focus');
        } catch (error) {
            Logger.warn('Could not focus the CodeGuardian panel', error);
        }
    }

    async refresh(): Promise<void> {
        if (!this.view) {
            return;
        }
        try {
            const info = await this.infoProvider();
            const nonce = crypto.randomBytes(16).toString('base64');
            this.view.webview.html = renderPanel(this.state, info, nonce, this.view.webview.cspSource);
        } catch (error) {
            Logger.error('Failed to render CodeGuardian panel', error);
        }
    }
}
