import * as vscode from 'vscode';
import { CodeIssue } from '@codeguardian/shared';
import { IAnalyzer } from './IAnalyzer';
import { Logger } from '../utils/Logger';

export class PatternAnalyzer implements IAnalyzer {
    readonly name = 'pattern';
    readonly supportedLanguages = ['javascript', 'typescript', 'javascriptreact', 'typescriptreact'];

    isEnabled(config: vscode.WorkspaceConfiguration): boolean {
        return true; // Pattern analysis is always enabled
    }

    canAnalyze(document: vscode.TextDocument): boolean {
        return this.supportedLanguages.includes(document.languageId);
    }

    async analyze(document: vscode.TextDocument): Promise<CodeIssue[]> {
        Logger.debug(`Running pattern analysis on ${document.fileName}`);
        
        const issues: CodeIssue[] = [];
        const text = document.getText();
        // Rules run on a copy with comments and string contents blanked out, so
        // "var " in a comment or "eval(" inside a string is not reported.
        const lines = maskCommentsAndStrings(text).split('\n');

        // Basic static analysis patterns
        const patterns = [
            {
                regex: /\bconsole\.(log|error|warn|debug)\s*\(/g,
                severity: 'low' as const,
                message: 'Console statement found - consider using proper logging',
                category: 'best-practices',
                ruleId: 'no-console'
            },
            {
                regex: /==\s*null|!=\s*null/g,
                severity: 'medium' as const,
                message: 'Use strict equality (=== / !==) when comparing with null',
                category: 'potential-bug',
                ruleId: 'eqeqeq'
            },
            {
                regex: /\bvar\s+/g,
                severity: 'low' as const,
                message: 'Use const or let instead of var',
                category: 'modern-javascript',
                ruleId: 'no-var'
            },
            {
                regex: /\.innerHTML\s*=/g,
                severity: 'high' as const,
                message: 'Direct innerHTML assignment may lead to XSS vulnerabilities',
                category: 'security',
                ruleId: 'no-inner-html'
            },
            {
                regex: /(?<![\w$.])eval\s*\(/g,
                severity: 'critical' as const,
                message: 'Use of eval() is dangerous and should be avoided',
                category: 'security',
                ruleId: 'no-eval'
            }
            // The former "array-bounds-check" rule (/\[\d+\]/) was removed: it flagged every
            // literal index such as items[0] and produced mostly false positives.
        ];

        // Check each line for patterns
        for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
            const line = lines[lineNumber];
            
            for (const pattern of patterns) {
                let match;
                pattern.regex.lastIndex = 0; // Reset regex
                
                while ((match = pattern.regex.exec(line)) !== null) {
                    const issue: CodeIssue = {
                        id: `pattern-${document.uri.toString()}-${lineNumber}-${match.index}`,
                        severity: pattern.severity,
                        message: pattern.message,
                        source: 'codeguardian-pattern',
                        location: {
                            file: document.uri.fsPath,
                            line: lineNumber,
                            column: match.index,
                            endLine: lineNumber,
                            endColumn: match.index + match[0].length
                        },
                        issueCode: pattern.ruleId,
                        category: pattern.category
                    };
                    
                    issues.push(issue);
                }
            }
        }

        // Additional TypeScript-specific checks
        if (document.languageId === 'typescript' || document.languageId === 'typescriptreact') {
            issues.push(...this.analyzeTypeScriptPatterns(document, lines));
        }

        Logger.debug(`Pattern analysis found ${issues.length} issues`);
        return issues;
    }

    private analyzeTypeScriptPatterns(document: vscode.TextDocument, lines: string[]): CodeIssue[] {
        const issues: CodeIssue[] = [];

        for (let lineNumber = 0; lineNumber < lines.length; lineNumber++) {
            const line = lines[lineNumber];
            
            // Check for functions without return types
            const functionRegex = /function\s+[a-zA-Z_$][a-zA-Z0-9_$]*\s*\([^)]*\)\s*\{/;
            if (functionRegex.test(line) && !line.includes(': ')) {
                issues.push({
                    id: `pattern-${document.uri.toString()}-${lineNumber}-return-type`,
                    severity: 'medium',
                    message: 'Function missing return type annotation',
                    source: 'codeguardian-pattern-ts',
                    location: {
                        file: document.uri.fsPath,
                        line: lineNumber,
                        column: 0,
                        endLine: lineNumber,
                        endColumn: line.length
                    },
                    issueCode: 'missing-return-type',
                    category: 'typescript'
                });
            }

            // Check for any types
            if (line.includes(': any') || line.includes('<any>')) {
                const match = line.indexOf(': any') !== -1 ? line.indexOf(': any') : line.indexOf('<any>');
                issues.push({
                    id: `pattern-${document.uri.toString()}-${lineNumber}-any-type`,
                    severity: 'medium',
                    message: 'Avoid using "any" type - use specific types instead',
                    source: 'codeguardian-pattern-ts',
                    location: {
                        file: document.uri.fsPath,
                        line: lineNumber,
                        column: match,
                        endLine: lineNumber,
                        endColumn: match + 5
                    },
                    issueCode: 'any-type',
                    category: 'typescript'
                });
            }
        }

        return issues;
    }
}

/**
 * Replace comment and string-literal contents with spaces, keeping line breaks
 * and column positions unchanged. Template-literal ${...} expressions are kept.
 */
export function maskCommentsAndStrings(text: string): string {
    const out = text.split('');
    let i = 0;
    const blank = (from: number, to: number) => {
        for (let k = from; k < to && k < out.length; k++) {
            if (out[k] !== '\n' && out[k] !== '\r') {
                out[k] = ' ';
            }
        }
    };
    while (i < text.length) {
        const ch = text[i];
        const next = text[i + 1];
        if (ch === '/' && next === '/') {
            const end = text.indexOf('\n', i);
            const stop = end === -1 ? text.length : end;
            blank(i, stop);
            i = stop;
        } else if (ch === '/' && next === '*') {
            const end = text.indexOf('*/', i + 2);
            const stop = end === -1 ? text.length : end + 2;
            blank(i, stop);
            i = stop;
        } else if (ch === '"' || ch === "'" || ch === '`') {
            let j = i + 1;
            while (j < text.length && text[j] !== ch) {
                if (text[j] === '\\') {
                    j += 2;
                    continue;
                }
                if (ch !== '`' && text[j] === '\n') {
                    break;
                }
                if (ch === '`' && text[j] === '$' && text[j + 1] === '{') {
                    blank(i + 1, j);
                    let depth = 1;
                    j += 2;
                    while (j < text.length && depth > 0) {
                        if (text[j] === '{') { depth++; }
                        else if (text[j] === '}') { depth--; }
                        j++;
                    }
                    i = j - 1;
                    continue;
                }
                j++;
            }
            blank(i + 1, j);
            i = j + 1;
        } else {
            i++;
        }
    }
    return out.join('');
}
