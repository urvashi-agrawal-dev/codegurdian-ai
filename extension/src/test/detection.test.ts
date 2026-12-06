import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { ESLintAnalyzer } from '../analyzers/ESLintAnalyzer';
import { TypeScriptAnalyzer } from '../analyzers/TypeScriptAnalyzer';
import { AnalysisEngine, isInExcludedFolder } from '../analyzers/AnalysisEngine';
import { findIssueAtPosition } from '../diagnostics/DiagnosticsProvider';
import { fakeDocument } from './helpers/fakes';

function tempFile(name: string, content: string): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cg-'));
    const file = path.join(dir, name);
    fs.writeFileSync(file, content);
    return file;
}

describe('ESLintAnalyzer (real ESLint)', () => {
    it('parses modern JavaScript and reports real rule violations instead of "Parsing error"', async () => {
        const code = [
            'import { readFile } from "fs";',
            'export const total = (items) => items.reduce((s, x) => s + x.price, 0);',
            'export async function load() {',
            '  const data = await readFile?.("x");',
            '  return dataa ?? data;',
            '}',
            'if (total == null) { console.log("never"); }'
        ].join('\n');
        const file = tempFile('cart.js', code);
        const issues = await new ESLintAnalyzer().analyze(fakeDocument(file, code, 'javascript'));
        const codes = issues.map(i => i.issueCode);

        expect(issues.some(i => /Parsing error/.test(i.message))).toBe(false);
        expect(codes).toContain('no-undef');
        expect(codes).toContain('eqeqeq');
        expect(codes).toContain('no-console');
        const undef = issues.find(i => i.issueCode === 'no-undef')!;
        expect(undef.message).toContain('dataa');
        expect(undef.location.line).toBe(4); // 0-based
    });

    it('parses TypeScript syntax with @typescript-eslint/parser', async () => {
        const code = 'interface User { name: string }\nexport function greet(u: User): string {\n  var s = `hi ${u.name}`;\n  return s;\n}\n';
        const file = tempFile('greet.ts', code);
        const issues = await new ESLintAnalyzer().analyze(fakeDocument(file, code, 'typescript'));
        expect(issues.some(i => /Parsing error/.test(i.message))).toBe(false);
        expect(issues.map(i => i.issueCode)).toContain('no-var');
    });

    it('still reports genuine syntax errors', async () => {
        const code = 'function broken( {\n  return 1;\n}\n';
        const file = tempFile('broken.js', code);
        const issues = await new ESLintAnalyzer().analyze(fakeDocument(file, code, 'javascript'));
        expect(issues).toHaveLength(1);
        expect(issues[0].issueCode).toBe('syntax-error');
    });
});

describe('TypeScriptAnalyzer (real TypeScript language service)', () => {
    it('reports type errors from the editor text and clears them once fixed (no stale diagnostics)', async () => {
        const bad = 'const count: number = "three";\nexport { count };\n';
        const file = tempFile('count.ts', bad);
        const analyzer = new TypeScriptAnalyzer();
        const doc = fakeDocument(file, bad, 'typescript', 1);

        const before = await analyzer.analyze(doc);
        const typeError = before.find(i => i.issueCode === 'TS2322');
        expect(typeError).toBeDefined();
        expect(typeError!.location.line).toBe(0);

        // Fix it in the editor only (file on disk still has the error).
        (doc as any).setText('const count: number = 3;\nexport { count };\n');
        const after = await analyzer.analyze(doc);
        expect(after.find(i => i.issueCode === 'TS2322')).toBeUndefined();
        analyzer.dispose();
    });

    it('detects undefined names in TypeScript', async () => {
        const code = 'export function f(): number {\n  return missingValue + 1;\n}\n';
        const file = tempFile('f.ts', code);
        const analyzer = new TypeScriptAnalyzer();
        const issues = await analyzer.analyze(fakeDocument(file, code, 'typescript'));
        expect(issues.some(i => i.issueCode === 'TS2304' && i.message.includes('missingValue'))).toBe(true);
        analyzer.dispose();
    });
});

describe('AnalysisEngine path filtering', () => {
    it('only skips real build/dependency folders', () => {
        expect(isInExcludedFolder('/proj/src/checkout.js')).toBe(false);
        expect(isInExcludedFolder('/proj/layout/header.ts')).toBe(false);
        expect(isInExcludedFolder('/proj/out/extension.js')).toBe(true);
        expect(isInExcludedFolder('C:\\proj\\node_modules\\x\\index.js')).toBe(true);
        expect(isInExcludedFolder('/proj/dist/app.js')).toBe(true);
    });

    it('analyses a file named checkout.js (previously skipped because it contains "out")', async () => {
        const code = 'var total = 1;\n';
        const file = tempFile('checkout.js', code);
        const issues = await new AnalysisEngine().analyzeDocument(fakeDocument(file, code, 'javascript'));
        expect(issues.length).toBeGreaterThan(0);
    });
});

describe('findIssueAtPosition', () => {
    const mk = (line: number, column: number, endColumn: number, severity: any, message: string) => ({
        id: message, severity, message, source: 't',
        location: { file: 'f', line, column, endLine: line, endColumn }
    });

    it('prefers the most severe issue containing the cursor, else the first on the line', () => {
        const issues = [mk(2, 0, 10, 'low', 'low'), mk(2, 4, 8, 'high', 'high'), mk(5, 3, 6, 'medium', 'other')];
        expect(findIssueAtPosition(issues, 2, 5)?.message).toBe('high');
        expect(findIssueAtPosition(issues, 2, 1)?.message).toBe('low');
        expect(findIssueAtPosition(issues, 5, 20)?.message).toBe('other');
        expect(findIssueAtPosition(issues, 9, 0)).toBeUndefined();
    });
});
