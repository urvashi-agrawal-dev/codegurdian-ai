import * as ts from 'typescript';
import * as path from 'path';
import { CodeWindow, TestFramework } from '../ai/featureTypes';

/**
 * Pure helpers for collecting code context. No VS Code APIs, so they are unit tested directly.
 * Line arguments named `line0` are 0-based (VS Code); returned line numbers are 1-based (human / AI).
 */

export function splitLines(text: string): string[] {
    return text.replace(/\r\n/g, '\n').split('\n');
}

/** Lines around `line0`, at most `radius` lines on each side. */
export function buildCodeWindow(text: string, line0: number, radius = 15): CodeWindow {
    const lines = splitLines(text);
    const target = Math.min(Math.max(0, line0), Math.max(0, lines.length - 1));
    const start = Math.max(0, target - radius);
    const end = Math.min(lines.length - 1, target + radius);
    return { startLine: start + 1, lines: lines.slice(start, end + 1) };
}

/** Grow a window so that it fully covers [startLine, endLine] (1-based), with a hard cap on size. */
export function expandWindow(text: string, window: CodeWindow, startLine: number, endLine: number, maxLines = 120): CodeWindow {
    const lines = splitLines(text);
    const windowEnd = window.startLine + window.lines.length - 1;
    const newStart = Math.max(1, Math.min(window.startLine, startLine));
    const newEnd = Math.min(lines.length, Math.max(windowEnd, endLine));
    if (newEnd - newStart + 1 > maxLines) {
        return window;
    }
    return { startLine: newStart, lines: lines.slice(newStart - 1, newEnd) };
}

export function extractImportLines(text: string): string[] {
    return splitLines(text)
        .map(line => line.trim())
        .filter(line => /^import\s/.test(line) || /\brequire\(\s*['"][^'"]+['"]\s*\)/.test(line))
        .slice(0, 50);
}

export interface FunctionInfo {
    name: string;
    /** 1-based, inclusive. */
    startLine: number;
    endLine: number;
    code: string;
    exported: boolean;
    kind: 'function' | 'arrow' | 'method' | 'class';
}

function scriptKindFor(fileName: string): ts.ScriptKind {
    const ext = path.extname(fileName).toLowerCase();
    switch (ext) {
        case '.tsx': return ts.ScriptKind.TSX;
        case '.jsx': return ts.ScriptKind.JSX;
        case '.js': case '.mjs': case '.cjs': return ts.ScriptKind.JS;
        default: return ts.ScriptKind.TS;
    }
}

function hasExportModifier(node: ts.Node): boolean {
    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
    return Boolean(modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword));
}

/** All named functions, arrow functions assigned to variables, class methods and classes in a file. */
export function listFunctions(text: string, fileName: string): FunctionInfo[] {
    const sourceFile = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true, scriptKindFor(fileName));
    const results: FunctionInfo[] = [];
    const exportedNames = new Set<string>();

    // `export { a, b }` and `module.exports = { a }` / `exports.a =` style exports.
    sourceFile.forEachChild(node => {
        if (ts.isExportDeclaration(node) && node.exportClause && ts.isNamedExports(node.exportClause)) {
            node.exportClause.elements.forEach(el => exportedNames.add((el.propertyName ?? el.name).text));
        }
    });
    if (/module\.exports|exports\.\w+\s*=/.test(text)) {
        const cjs = /exports\.(\w+)\s*=|module\.exports\s*=\s*\{([^}]*)\}/g;
        let match: RegExpExecArray | null;
        while ((match = cjs.exec(text)) !== null) {
            if (match[1]) {
                exportedNames.add(match[1]);
            }
            if (match[2]) {
                match[2].split(',').map(s => s.split(':')[0].trim()).filter(Boolean).forEach(n => exportedNames.add(n));
            }
        }
    }

    const add = (name: string, node: ts.Node, exportedDirect: boolean, kind: FunctionInfo['kind']) => {
        const start = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)).line + 1;
        const end = sourceFile.getLineAndCharacterOfPosition(node.getEnd()).line + 1;
        results.push({
            name,
            startLine: start,
            endLine: end,
            code: text.slice(node.getStart(sourceFile), node.getEnd()),
            exported: exportedDirect || exportedNames.has(name),
            kind
        });
    };

    const visit = (node: ts.Node, className?: string, classExported = false) => {
        if (ts.isFunctionDeclaration(node) && node.name && node.body) {
            add(node.name.text, node, hasExportModifier(node), 'function');
        } else if (ts.isVariableStatement(node)) {
            const exported = hasExportModifier(node);
            for (const decl of node.declarationList.declarations) {
                if (ts.isIdentifier(decl.name) && decl.initializer
                    && (ts.isArrowFunction(decl.initializer) || ts.isFunctionExpression(decl.initializer))) {
                    add(decl.name.text, node, exported, 'arrow');
                }
            }
        } else if (ts.isClassDeclaration(node) && node.name) {
            const exported = hasExportModifier(node) || exportedNames.has(node.name.text);
            add(node.name.text, node, exported, 'class');
            node.members.forEach(member => visit(member, node.name!.text, exported));
            return;
        } else if (ts.isMethodDeclaration(node) && node.body && className && ts.isIdentifier(node.name)) {
            add(`${className}.${node.name.text}`, node, classExported, 'method');
        }
        ts.forEachChild(node, child => visit(child, className, classExported));
    };
    sourceFile.forEachChild(node => visit(node));
    return results;
}

/** The innermost function/method containing `line0`, falling back to the innermost class. */
export function findEnclosingFunction(text: string, fileName: string, line0: number): FunctionInfo | undefined {
    const line = line0 + 1;
    const containing = listFunctions(text, fileName).filter(f => f.startLine <= line && f.endLine >= line);
    const nonClass = containing.filter(f => f.kind !== 'class');
    const pool = nonClass.length > 0 ? nonClass : containing;
    return pool.sort((a, b) => (a.endLine - a.startLine) - (b.endLine - b.startLine))[0];
}

/** Pick a test framework from a package.json's dependencies. Defaults to Vitest. */
export function detectTestFramework(packageJsonText: string | undefined): TestFramework {
    if (!packageJsonText) {
        return 'vitest';
    }
    try {
        const pkg = JSON.parse(packageJsonText);
        const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
        if (deps.vitest) { return 'vitest'; }
        if (deps.jest || deps['ts-jest'] || deps['@jest/globals']) { return 'jest'; }
        if (deps.mocha) { return 'mocha'; }
        const testScript: string = pkg.scripts?.test ?? '';
        if (/node\s+--test/.test(testScript)) { return 'node:test'; }
    } catch {
        // invalid package.json
    }
    return 'vitest';
}

/** Where to save generated tests: next to the source file, `<name>.test.<ext>`. */
export function testFileFor(sourcePath: string): { testPath: string; moduleSpecifier: string } {
    const dir = path.dirname(sourcePath);
    const ext = path.extname(sourcePath);
    const base = path.basename(sourcePath, ext);
    return {
        testPath: path.join(dir, `${base}.test${ext || '.js'}`),
        moduleSpecifier: `./${base}`
    };
}
