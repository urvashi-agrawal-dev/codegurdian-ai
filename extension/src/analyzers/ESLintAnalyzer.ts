import * as vscode from 'vscode';
import { ESLint } from 'eslint';
import { CodeIssue } from '@codeguardian/shared';
import { IAnalyzer } from './IAnalyzer';
import { Logger } from '../utils/Logger';
import * as path from 'path';

export class ESLintAnalyzer implements IAnalyzer {
    readonly name = 'eslint';
    readonly supportedLanguages = ['javascript', 'typescript', 'javascriptreact', 'typescriptreact'];
    
    private eslintCache = new Map<string, ESLint>();

    isEnabled(config: vscode.WorkspaceConfiguration): boolean {
        // `config` is already scoped to the "codeguardian" section.
        return config.get('analysis.eslint.enabled', true);
    }

    canAnalyze(document: vscode.TextDocument): boolean {
        return this.supportedLanguages.includes(document.languageId);
    }

    async analyze(document: vscode.TextDocument): Promise<CodeIssue[]> {
        if (!this.canAnalyze(document)) {
            return [];
        }

        try {
            Logger.debug(`Running ESLint analysis on ${document.fileName}`);
            
            const eslint = await this.getESLintInstance(document);
            if (!eslint) {
                Logger.debug('ESLint not available for this file');
                return [];
            }

            if (/\.(ts|tsx|mts|cts)$/i.test(document.fileName) && !ESLintAnalyzer.resolveTypeScriptParser()) {
                return [];
            }

            const text = document.getText();
            const results = await eslint.lintText(text, {
                filePath: document.uri.fsPath
            });

            const issues: CodeIssue[] = [];
            
            for (const result of results) {
                for (const message of result.messages) {
                    const issue: CodeIssue = {
                        id: `eslint-${document.uri.toString()}-${message.line}-${message.column}-${message.ruleId ?? 'parse'}`,
                        severity: this.mapESLintSeverity(message.severity),
                        message: message.message,
                        source: 'eslint',
                        location: {
                            file: document.uri.fsPath,
                            line: Math.max(0, message.line - 1), // ESLint is 1-based, VS Code is 0-based
                            column: Math.max(0, message.column - 1),
                            endLine: message.endLine ? Math.max(0, message.endLine - 1) : undefined,
                            endColumn: message.endColumn ? Math.max(0, message.endColumn - 1) : undefined
                        },
                        issueCode: message.ruleId || (message.fatal ? 'syntax-error' : 'eslint-error'),
                        category: this.getESLintCategory(message.ruleId || undefined)
                    };
                    
                    issues.push(issue);
                }
            }

            Logger.debug(`ESLint analysis found ${issues.length} issues`);
            return issues;
        } catch (error) {
            Logger.error(`ESLint analysis failed for ${document.fileName}`, error);
            return [];
        }
    }

    private async getESLintInstance(document: vscode.TextDocument): Promise<ESLint | null> {
        try {
            const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
            const cacheKey = workspaceFolder?.uri.fsPath || 'default';

            let eslint = this.eslintCache.get(cacheKey);
            if (!eslint) {
                eslint = new ESLint(ESLintAnalyzer.createOptions(workspaceFolder?.uri.fsPath || path.dirname(document.uri.fsPath)));
                this.eslintCache.set(cacheKey, eslint);
            }

            if (await eslint.isPathIgnored(document.uri.fsPath)) {
                Logger.debug(`File ${document.fileName} is ignored by ESLint`);
                return null;
            }
            return eslint;
        } catch (error) {
            Logger.warn(`Failed to create ESLint instance: ${error}`);
            return null;
        }
    }

    /**
     * Self-contained ESLint configuration. Previously ESLint ran with its default
     * parser settings (ES5, scripts only), so any modern file produced a single
     * "Parsing error". We now parse modern JavaScript, and TypeScript through
     * @typescript-eslint/parser, without depending on the user's own ESLint setup.
     */
    static createOptions(cwd: string): ESLint.Options {
        const tsParser = ESLintAnalyzer.resolveTypeScriptParser();
        const overrides: any[] = [];
        if (tsParser) {
            overrides.push({
                files: ['*.ts', '*.tsx', '*.mts', '*.cts'],
                parser: tsParser,
                rules: {
                    // The TypeScript analyzer reports these more accurately for TS files.
                    'no-undef': 'off',
                    'no-unused-vars': 'off',
                    'no-redeclare': 'off',
                    'no-dupe-class-members': 'off'
                }
            });
        }
        return {
            cwd,
            useEslintrc: false,
            errorOnUnmatchedPattern: false,
            baseConfig: {
                root: true,
                extends: ['eslint:recommended'],
                parserOptions: {
                    ecmaVersion: 'latest',
                    sourceType: 'module',
                    ecmaFeatures: { jsx: true }
                },
                env: { es2022: true, browser: true, node: true },
                rules: {
                    'no-console': 'warn',
                    'no-eval': 'error',
                    'no-implied-eval': 'error',
                    'no-var': 'warn',
                    'eqeqeq': 'warn',
                    'no-unused-vars': 'warn'
                },
                overrides
            } as any
        };
    }

    private static resolveTypeScriptParser(): string | undefined {
        try {
            return require.resolve('@typescript-eslint/parser');
        } catch {
            Logger.warn('@typescript-eslint/parser not found; ESLint will skip TypeScript files');
            return undefined;
        }
    }

    private mapESLintSeverity(eslintSeverity: number): 'critical' | 'high' | 'medium' | 'low' {
        switch (eslintSeverity) {
            case 2: // Error
                return 'high';
            case 1: // Warning
                return 'medium';
            default:
                return 'low';
        }
    }

    private getESLintCategory(ruleId?: string): string {
        if (!ruleId) {return 'eslint';}
        
        // Categorize common ESLint rules
        const securityRules = ['no-eval', 'no-implied-eval', 'no-new-func', 'no-script-url'];
        const bestPracticeRules = ['no-console', 'no-debugger', 'no-alert'];
        const styleRules = ['semi', 'quotes', 'indent', 'comma-dangle'];
        const errorRules = ['no-undef', 'no-unused-vars', 'no-redeclare'];
        
        if (securityRules.includes(ruleId)) {return 'security';}
        if (bestPracticeRules.includes(ruleId)) {return 'best-practices';}
        if (styleRules.includes(ruleId)) {return 'style';}
        if (errorRules.includes(ruleId)) {return 'error';}
        
        return 'eslint';
    }

    dispose(): void {
        this.eslintCache.clear();
    }
}