import * as vscode from 'vscode';

export class Logger {
    private static outputChannel: vscode.OutputChannel | undefined;

    /** Returns undefined outside VS Code (e.g. unit tests), where we log to the console only. */
    private static getOutputChannel(): Pick<vscode.OutputChannel, 'appendLine' | 'show'> {
        if (!this.outputChannel) {
            try {
                this.outputChannel = vscode.window.createOutputChannel('CodeGuardian AI');
            } catch {
                return { appendLine: () => undefined, show: () => undefined };
            }
        }
        return this.outputChannel;
    }

    static show(): void {
        this.getOutputChannel().show(true);
    }

    static info(message: string, ...args: any[]): void {
        const timestamp = new Date().toISOString();
        const formattedMessage = `[${timestamp}] INFO: ${message}`;
        
        console.log(formattedMessage, ...args);
        this.getOutputChannel().appendLine(formattedMessage + (args.length > 0 ? ' ' + JSON.stringify(args) : ''));
    }

    static error(message: string, error?: any): void {
        const timestamp = new Date().toISOString();
        const formattedMessage = `[${timestamp}] ERROR: ${message}`;
        
        console.error(formattedMessage, error);
        this.getOutputChannel().appendLine(formattedMessage + (error ? ' ' + (error.stack || error.toString()) : ''));
    }

    static warn(message: string, ...args: any[]): void {
        const timestamp = new Date().toISOString();
        const formattedMessage = `[${timestamp}] WARN: ${message}`;
        
        console.warn(formattedMessage, ...args);
        this.getOutputChannel().appendLine(formattedMessage + (args.length > 0 ? ' ' + JSON.stringify(args) : ''));
    }

    static debug(message: string, ...args: any[]): void {
        let enabled = false;
        try {
            enabled = Boolean(vscode.workspace.getConfiguration('codeguardian').get('debug.enableLogging', false));
        } catch {
            enabled = false;
        }
        if (enabled) {
            const timestamp = new Date().toISOString();
            const formattedMessage = `[${timestamp}] DEBUG: ${message}`;
            
            console.debug(formattedMessage, ...args);
            this.getOutputChannel().appendLine(formattedMessage + (args.length > 0 ? ' ' + JSON.stringify(args) : ''));
        }
    }

    static dispose(): void {
        if (this.outputChannel) {
            this.outputChannel.dispose();
            this.outputChannel = undefined;
        }
    }
}