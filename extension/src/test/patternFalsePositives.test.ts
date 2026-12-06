import { describe, it, expect } from 'vitest';
import * as vscode from 'vscode';
import { PatternAnalyzer, maskCommentsAndStrings } from '../analyzers/PatternAnalyzer';

const doc = (text: string) => ({
    languageId: 'javascript', fileName: 'a.js', uri: { fsPath: '/a.js', toString: () => 'file:///a.js' }, getText: () => text
}) as unknown as vscode.TextDocument;

describe('PatternAnalyzer false positives (audit bug 7)', () => {
    it('ignores comments, strings and look-alike identifiers', async () => {
        const code = [
            '// var x = 1; eval("no")',
            'const msg = "use eval( carefully and var  less";',
            'const first = items[0];',
            'retrieval(1);',
            'const t = `template ${value} with var inside`;',
            '/* console.log("x") */'
        ].join('\n');
        expect(await new PatternAnalyzer().analyze(doc(code))).toEqual([]);
    });

    it('still finds real problems, including inside template expressions', async () => {
        const code = 'var a = 1;\nconst t = `${eval("1")}`;\nconsole.log(a);';
        const codes = (await new PatternAnalyzer().analyze(doc(code))).map(i => i.issueCode).sort();
        expect(codes).toEqual(['no-console', 'no-eval', 'no-var']);
    });

    it('keeps line and column positions when masking', () => {
        const code = 'a = "xy" // c\nb';
        const masked = maskCommentsAndStrings(code);
        expect(masked.length).toBe(code.length);
        expect(masked).toBe('a = "  "     \nb');
    });
});
