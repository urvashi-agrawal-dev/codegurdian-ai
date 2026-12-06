import * as vscode from 'vscode';
import { AIConfigSource, AISettings } from '../ai/AIService';
import { apiKeyFromEnv, getProviderPreset, PROVIDERS, ProviderPreset } from '../ai/providers';

const SECRET_PREFIX = 'codeguardian.ai.apiKey.';

/**
 * Reads AI settings from VS Code configuration and the API key from
 * VS Code SecretStorage (OS keychain), falling back to environment variables.
 * The key is never written to settings.json or logs.
 */
export class AIConfiguration implements AIConfigSource {
    private readonly onDidChangeEmitter = new vscode.EventEmitter<void>();
    readonly onDidChange = this.onDidChangeEmitter.event;

    constructor(private readonly secrets: vscode.SecretStorage, private readonly env: NodeJS.ProcessEnv = process.env) {}

    getSettings(): AISettings {
        const config = vscode.workspace.getConfiguration('codeguardian');
        return {
            provider: config.get<string>('ai.provider', 'groq'),
            model: config.get<string>('ai.model', ''),
            baseUrl: config.get<string>('ai.baseUrl', ''),
            timeoutSeconds: config.get<number>('ai.timeoutSeconds', 60),
            maxRetries: config.get<number>('ai.maxRetries', 2)
        };
    }

    getPreset(): ProviderPreset {
        return getProviderPreset(this.getSettings().provider);
    }

    async getApiKey(preset: ProviderPreset): Promise<string | undefined> {
        const stored = await this.secrets.get(SECRET_PREFIX + preset.id);
        if (stored && stored.trim()) {
            return stored.trim();
        }
        return apiKeyFromEnv(preset, this.env);
    }

    /** Describes where the key comes from, without revealing it. */
    async describeKeySource(preset: ProviderPreset = this.getPreset()): Promise<string> {
        if (await this.secrets.get(SECRET_PREFIX + preset.id)) {
            return 'VS Code secret storage';
        }
        const envName = preset.envVars.find(name => this.env[name]?.trim());
        if (envName) {
            return `environment variable ${envName}`;
        }
        return preset.requiresKey ? 'not set' : 'not required';
    }

    async promptAndStoreApiKey(): Promise<boolean> {
        const preset = this.getPreset();
        const key = await vscode.window.showInputBox({
            title: `CodeGuardian: API key for ${preset.label}`,
            prompt: `Stored in your OS keychain via VS Code secret storage. ${preset.keyUrl ? `Get a key at ${preset.keyUrl}` : ''}`,
            password: true,
            ignoreFocusOut: true,
            placeHolder: 'Paste your API key',
            validateInput: value => (value.trim().length < 8 ? 'That does not look like an API key' : undefined)
        });
        if (!key) {
            return false;
        }
        await this.secrets.store(SECRET_PREFIX + preset.id, key.trim());
        this.onDidChangeEmitter.fire();
        vscode.window.showInformationMessage(`CodeGuardian: API key for ${preset.label} saved securely.`);
        return true;
    }

    async clearApiKey(): Promise<void> {
        const preset = this.getPreset();
        await this.secrets.delete(SECRET_PREFIX + preset.id);
        this.onDidChangeEmitter.fire();
        vscode.window.showInformationMessage(`CodeGuardian: stored API key for ${preset.label} removed.`);
    }

    async selectProvider(): Promise<void> {
        const items = Object.values(PROVIDERS).map(p => ({
            label: p.label,
            description: p.defaultModel ? `default model: ${p.defaultModel}` : 'set base URL and model',
            id: p.id
        }));
        const picked = await vscode.window.showQuickPick(items, { title: 'CodeGuardian: choose AI provider' });
        if (!picked) {
            return;
        }
        await vscode.workspace.getConfiguration('codeguardian')
            .update('ai.provider', picked.id, vscode.ConfigurationTarget.Global);
        this.onDidChangeEmitter.fire();
        const preset = getProviderPreset(picked.id);
        if (preset.requiresKey && !(await this.getApiKey(preset))) {
            await this.promptAndStoreApiKey();
        }
    }

    dispose(): void {
        this.onDidChangeEmitter.dispose();
    }
}
