/**
 * Minimal in-memory stand-in for the `vscode` module, used only by unit tests
 * (see vitest.config.ts). It implements just what CodeGuardian's code touches.
 */
import { vi } from 'vitest';

export class Position {
    constructor(public readonly line: number, public readonly character: number) {}
}

export class Range {
    readonly start: Position;
    readonly end: Position;
    constructor(a: Position | number, b: Position | number, c?: number, d?: number) {
        if (typeof a === 'number') {
            this.start = new Position(a, b as number);
            this.end = new Position(c as number, d as number);
        } else {
            this.start = a;
            this.end = b as Position;
        }
    }
    contains(pos: Position): boolean {
        const afterStart = pos.line > this.start.line || (pos.line === this.start.line && pos.character >= this.start.character);
        const beforeEnd = pos.line < this.end.line || (pos.line === this.end.line && pos.character <= this.end.character);
        return afterStart && beforeEnd;
    }
}

export class Selection extends Range {
    get active(): Position { return this.end; }
    get isEmpty(): boolean { return this.start.line === this.end.line && this.start.character === this.end.character; }
}

export class Uri {
    private constructor(public readonly scheme: string, public readonly path: string, public readonly query = '') {}
    static file(p: string): Uri { return new Uri('file', p); }
    static from(c: { scheme: string; path: string; query?: string }): Uri { return new Uri(c.scheme, c.path, c.query ?? ''); }
    get fsPath(): string { return this.path; }
    toString(): string { return `${this.scheme}://${this.path}${this.query ? `?${this.query}` : ''}`; }
}

export class EventEmitter<T> {
    private listeners: Array<(e: T) => void> = [];
    event = (listener: (e: T) => void) => {
        this.listeners.push(listener);
        return { dispose: () => { this.listeners = this.listeners.filter(l => l !== listener); } };
    };
    fire(e: T): void { this.listeners.forEach(l => l(e)); }
    dispose(): void { this.listeners = []; }
}

export class WorkspaceEdit {
    readonly replacements: Array<{ uri: Uri; range: Range; text: string }> = [];
    replace(uri: Uri, range: Range, text: string): void { this.replacements.push({ uri, range, text }); }
}

export enum DiagnosticSeverity { Error = 0, Warning = 1, Information = 2, Hint = 3 }
export enum DiagnosticTag { Unnecessary = 1, Deprecated = 2 }
export enum ViewColumn { Active = -1, Beside = -2, One = 1 }
export enum ProgressLocation { SourceControl = 1, Window = 10, Notification = 15 }
export enum ConfigurationTarget { Global = 1, Workspace = 2, WorkspaceFolder = 3 }
export enum TextEditorRevealType { Default = 0, InCenter = 1 }

export class Diagnostic {
    source?: string;
    code?: string | number;
    tags?: DiagnosticTag[];
    constructor(public range: Range, public message: string, public severity: DiagnosticSeverity = DiagnosticSeverity.Error) {}
}

export class CodeActionKind {
    static readonly QuickFix = new CodeActionKind('quickfix');
    static readonly Refactor = new CodeActionKind('refactor');
    constructor(public readonly value: string) {}
}

export class CodeAction {
    command?: unknown;
    diagnostics?: Diagnostic[];
    isPreferred?: boolean;
    constructor(public title: string, public kind?: CodeActionKind) {}
}

const configValues = new Map<string, unknown>();
/** Test helper: set a `codeguardian.*` setting. */
export function __setConfig(key: string, value: unknown): void { configValues.set(key, value); }
export function __resetConfig(): void { configValues.clear(); }

export const workspace = {
    getConfiguration: vi.fn((section?: string) => ({
        get: (key: string, defaultValue?: unknown) => {
            const full = section ? `${section}.${key}` : key;
            return configValues.has(full) ? configValues.get(full) : defaultValue;
        },
        update: vi.fn(async () => undefined)
    })),
    onDidChangeConfiguration: vi.fn(() => ({ dispose: () => undefined })),
    getWorkspaceFolder: vi.fn(() => undefined),
    asRelativePath: vi.fn((uri: Uri | string) => (typeof uri === 'string' ? uri : uri.fsPath)),
    openTextDocument: vi.fn(),
    applyEdit: vi.fn(async () => true),
    onDidChangeTextDocument: vi.fn(() => ({ dispose: () => undefined })),
    onDidSaveTextDocument: vi.fn(() => ({ dispose: () => undefined })),
    onDidCloseTextDocument: vi.fn(() => ({ dispose: () => undefined })),
    registerTextDocumentContentProvider: vi.fn(() => ({ dispose: () => undefined })),
    findFiles: vi.fn(async () => []),
    fs: { readFile: vi.fn(), writeFile: vi.fn(), stat: vi.fn() }
};

export const window = {
    createOutputChannel: vi.fn(() => ({ appendLine: vi.fn(), show: vi.fn(), dispose: vi.fn() })),
    showInformationMessage: vi.fn(async () => undefined),
    showWarningMessage: vi.fn(async () => undefined),
    showErrorMessage: vi.fn(async () => undefined),
    showInputBox: vi.fn(async () => undefined),
    showQuickPick: vi.fn(async () => undefined),
    showTextDocument: vi.fn(async () => undefined),
    withProgress: vi.fn(async (_opts: unknown, task: (p: unknown, t: unknown) => Promise<unknown>) =>
        task({ report: vi.fn() }, { onCancellationRequested: vi.fn() })),
    onDidChangeActiveTextEditor: vi.fn(() => ({ dispose: () => undefined })),
    registerWebviewViewProvider: vi.fn(() => ({ dispose: () => undefined })),
    activeTextEditor: undefined as unknown,
    visibleTextEditors: [] as unknown[]
};

export const commands = {
    executeCommand: vi.fn(async () => undefined),
    registerCommand: vi.fn(() => ({ dispose: () => undefined }))
};

export const languages = {
    createDiagnosticCollection: vi.fn(() => ({ set: vi.fn(), delete: vi.fn(), dispose: vi.fn() })),
    getDiagnostics: vi.fn(() => []),
    registerCodeActionsProvider: vi.fn(() => ({ dispose: () => undefined }))
};
