import * as vscode from 'vscode';
import * as ts from 'typescript';
import { CodeIssue } from '@codeguardian/shared';
import { IAnalyzer } from './IAnalyzer';
import { Logger } from '../utils/Logger';
import * as path from 'path';

export class TypeScriptAnalyzer implements IAnalyzer {
    readonly name = 'typescript';
    readonly supportedLanguages = ['typescript', 'typescriptreact'];
    
    /** One incremental language service per tsconfig (or per standalone file). */
    private services = new Map<string, ProjectService>();

    isEnabled(config: vscode.WorkspaceConfiguration): boolean {
        // `config` is already scoped to the "codeguardian" section.
        return config.get('analysis.typescript.enabled', true);
    }

    canAnalyze(document: vscode.TextDocument): boolean {
        return this.supportedLanguages.includes(document.languageId);
    }

    async analyze(document: vscode.TextDocument): Promise<CodeIssue[]> {
        if (!this.canAnalyze(document)) {
            return [];
        }

        try {
            Logger.debug(`Running TypeScript analysis on ${document.fileName}`);
            
            // Analyse the *current editor text*, not the file on disk, so diagnostics
            // update while typing and disappear as soon as an error is fixed.
            const project = this.getProjectService(document.uri.fsPath);
            project.setOverlay(document.uri.fsPath, document.getText(), document.version);
            const program = project.service.getProgram();
            if (!program) {
                Logger.debug('TypeScript program not available for this file');
                return [];
            }

            const sourceFile = program.getSourceFile(project.normalize(document.uri.fsPath));
            if (!sourceFile) {
                Logger.debug('Could not get TypeScript source file');
                return [];
            }

            const issues: CodeIssue[] = [];
            
            // Get TypeScript diagnostics
            const diagnostics = [
                ...program.getSemanticDiagnostics(sourceFile),
                ...program.getSyntacticDiagnostics(sourceFile)
            ];

            for (const diagnostic of diagnostics) {
                if (diagnostic.file && diagnostic.start !== undefined) {
                    const position = diagnostic.file.getLineAndCharacterOfPosition(diagnostic.start);
                    const endPosition = diagnostic.start + (diagnostic.length || 0);
                    const endLineChar = diagnostic.file.getLineAndCharacterOfPosition(endPosition);
                    
                    const issue: CodeIssue = {
                        id: `typescript-${document.uri.toString()}-${position.line}-${position.character}-${diagnostic.code}`,
                        severity: this.mapTypeScriptSeverity(diagnostic.category),
                        message: ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'),
                        source: 'typescript',
                        location: {
                            file: document.uri.fsPath,
                            line: position.line,
                            column: position.character,
                            endLine: endLineChar.line,
                            endColumn: endLineChar.character
                        },
                        issueCode: `TS${diagnostic.code}`,
                        category: this.getTypeScriptCategory(diagnostic.code)
                    };
                    
                    issues.push(issue);
                }
            }

            // Add semantic analysis for additional issues
            const semanticIssues = this.performSemanticAnalysis(sourceFile, document.uri.fsPath);
            issues.push(...semanticIssues);

            Logger.debug(`TypeScript analysis found ${issues.length} issues`);
            return issues;
        } catch (error) {
            Logger.error(`TypeScript analysis failed for ${document.fileName}`, error);
            return [];
        }
    }

    private getProjectService(fileName: string): ProjectService {
        const configPath = ts.findConfigFile(path.dirname(fileName), ts.sys.fileExists, 'tsconfig.json');
        let key = configPath ?? `standalone:${fileName}`;
        let project = this.services.get(key);
        if (project && configPath && !project.includesFile(fileName)) {
            // File is not part of that tsconfig's program: analyse it standalone.
            key = `standalone:${fileName}`;
            project = this.services.get(key);
        }
        if (!project) {
            project = configPath && key === configPath
                ? ProjectService.fromConfig(configPath, fileName)
                : ProjectService.standalone(fileName);
            this.services.set(key, project);
        }
        return project;
    }

    private performSemanticAnalysis(sourceFile: ts.SourceFile, documentPath: string): CodeIssue[] {
        const issues: CodeIssue[] = [];

        const visit = (node: ts.Node) => {
            // Check for missing return types on functions
            if (ts.isFunctionDeclaration(node) && node.name && !node.type) {
                const position = sourceFile.getLineAndCharacterOfPosition(node.name.getStart(sourceFile));
                issues.push({
                    id: `typescript-semantic-${sourceFile.fileName}-${position.line}-${position.character}-missing-return-type`,
                    severity: 'medium',
                    message: `Function '${node.name.text}' should have an explicit return type`,
                    source: 'typescript-semantic',
                    location: {
                        file: documentPath,
                        line: position.line,
                        column: position.character,
                        endLine: position.line,
                        endColumn: position.character + node.name.text.length
                    },
                    issueCode: 'missing-return-type',
                    category: 'typescript'
                });
            }

            ts.forEachChild(node, visit);
        };

        visit(sourceFile);
        return issues;
    }

    private mapTypeScriptSeverity(category: ts.DiagnosticCategory): 'critical' | 'high' | 'medium' | 'low' {
        switch (category) {
            case ts.DiagnosticCategory.Error:
                return 'high';
            case ts.DiagnosticCategory.Warning:
                return 'medium';
            case ts.DiagnosticCategory.Suggestion:
                return 'low';
            case ts.DiagnosticCategory.Message:
                return 'low';
            default:
                return 'medium';
        }
    }

    private getTypeScriptCategory(code: number): string {
        // Common TypeScript error categorization
        const typeErrors = [2322, 2339, 2345, 2554]; // Type assignment, property access, argument errors
        const moduleErrors = [2307, 2305, 2304]; // Module resolution errors
        const syntaxErrors = [1005, 1009, 1014]; // Syntax errors
        
        if (typeErrors.includes(code)) {return 'type-error';}
        if (moduleErrors.includes(code)) {return 'module-error';}
        if (syntaxErrors.includes(code)) {return 'syntax-error';}
        
        return 'typescript';
    }

    dispose(): void {
        for (const project of this.services.values()) {
            project.service.dispose();
        }
        this.services.clear();
    }
}

const DEFAULT_OPTIONS: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2020,
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10,
    strict: true,
    esModuleInterop: true,
    skipLibCheck: true,
    forceConsistentCasingInFileNames: true,
    allowJs: true,
    checkJs: false,
    noEmit: true
};

/**
 * A TypeScript LanguageService whose host serves open-editor text ("overlays")
 * in place of the file on disk. Versions make it incremental, so re-analysis
 * after each keystroke only re-checks what changed.
 */
class ProjectService {
    readonly service: ts.LanguageService;
    private readonly overlays = new Map<string, { text: string; version: number }>();
    private readonly rootFiles: Set<string>;

    private constructor(rootFiles: string[], private readonly options: ts.CompilerOptions, private readonly currentDirectory: string) {
        this.rootFiles = new Set(rootFiles.map(f => this.normalize(f)));
        const host: ts.LanguageServiceHost = {
            getScriptFileNames: () => Array.from(this.rootFiles),
            getScriptVersion: fileName => String(this.overlays.get(this.normalize(fileName))?.version ?? 0),
            getScriptSnapshot: fileName => {
                const overlay = this.overlays.get(this.normalize(fileName));
                if (overlay) {
                    return ts.ScriptSnapshot.fromString(overlay.text);
                }
                const text = ts.sys.readFile(fileName);
                return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
            },
            getCurrentDirectory: () => this.currentDirectory,
            getCompilationSettings: () => this.options,
            getDefaultLibFileName: opts => ts.getDefaultLibFilePath(opts),
            fileExists: fileName => this.overlays.has(this.normalize(fileName)) || ts.sys.fileExists(fileName),
            readFile: fileName => this.overlays.get(this.normalize(fileName))?.text ?? ts.sys.readFile(fileName),
            readDirectory: ts.sys.readDirectory,
            directoryExists: ts.sys.directoryExists,
            getDirectories: ts.sys.getDirectories
        };
        this.service = ts.createLanguageService(host, ts.createDocumentRegistry());
    }

    static fromConfig(configPath: string, fileName: string): ProjectService {
        const configFile = ts.readConfigFile(configPath, ts.sys.readFile);
        if (configFile.error) {
            Logger.warn(`Error reading ${configPath}: ${ts.flattenDiagnosticMessageText(configFile.error.messageText, '\n')}`);
            return ProjectService.standalone(fileName);
        }
        const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, path.dirname(configPath));
        return new ProjectService(parsed.fileNames, { ...parsed.options, noEmit: true }, path.dirname(configPath));
    }

    static standalone(fileName: string): ProjectService {
        return new ProjectService([fileName], DEFAULT_OPTIONS, path.dirname(fileName));
    }

    normalize(fileName: string): string {
        return path.resolve(fileName).replace(/\\/g, '/');
    }

    includesFile(fileName: string): boolean {
        return this.rootFiles.has(this.normalize(fileName));
    }

    setOverlay(fileName: string, text: string, version: number): void {
        const key = this.normalize(fileName);
        const existing = this.overlays.get(key);
        if (!existing || existing.text !== text) {
            // Always move forward so the service notices the change.
            this.overlays.set(key, { text, version: Math.max(version, (existing?.version ?? 0) + 1) });
        }
        this.rootFiles.add(key);
    }
}