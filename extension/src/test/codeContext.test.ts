import { describe, it, expect } from 'vitest';
import {
    buildCodeWindow, detectTestFramework, expandWindow, extractImportLines, findEnclosingFunction, listFunctions, testFileFor
} from '../context/codeContext';

const source = `import { a } from './a';
const fs = require('fs');

export function add(x: number, y: number): number {
  return x + y;
}

const half = (n: number) => {
  return n / 2;
};

class Calculator {
  multiply(a: number, b: number) {
    return a * b;
  }
}

module.exports = { half };
`;

describe('code context helpers', () => {
    it('builds a 1-based window around a 0-based line, clamped to the file', () => {
        const w = buildCodeWindow('a\nb\nc\nd\ne', 0, 2);
        expect(w).toEqual({ startLine: 1, lines: ['a', 'b', 'c'] });
        const end = buildCodeWindow('a\nb\nc\nd\ne', 4, 1);
        expect(end).toEqual({ startLine: 4, lines: ['d', 'e'] });
    });

    it('expands a window to cover a range but respects the size cap', () => {
        const text = Array.from({ length: 50 }, (_, i) => `line${i + 1}`).join('\n');
        const w = buildCodeWindow(text, 20, 2);
        expect(expandWindow(text, w, 15, 30)).toMatchObject({ startLine: 15 });
        expect(expandWindow(text, w, 15, 30).lines.at(-1)).toBe('line30');
        expect(expandWindow(text, w, 1, 50, 10)).toBe(w);
    });

    it('extracts import and require lines', () => {
        expect(extractImportLines(source)).toEqual(["import { a } from './a';", "const fs = require('fs');"]);
    });

    it('lists functions, arrow functions, classes and methods with export status', () => {
        const fns = listFunctions(source, 'calc.ts');
        const byName = Object.fromEntries(fns.map(f => [f.name, f]));
        expect(byName.add).toMatchObject({ startLine: 4, endLine: 6, exported: true, kind: 'function' });
        expect(byName.half).toMatchObject({ kind: 'arrow', exported: true });
        expect(byName.Calculator).toMatchObject({ kind: 'class', exported: false });
        expect(byName['Calculator.multiply']).toMatchObject({ kind: 'method', startLine: 13 });
    });

    it('finds the innermost enclosing function', () => {
        expect(findEnclosingFunction(source, 'calc.ts', 4)?.name).toBe('add');
        expect(findEnclosingFunction(source, 'calc.ts', 13)?.name).toBe('Calculator.multiply');
        expect(findEnclosingFunction(source, 'calc.ts', 1)).toBeUndefined();
    });

    it('detects the test framework from package.json', () => {
        expect(detectTestFramework(JSON.stringify({ devDependencies: { vitest: '^1' } }))).toBe('vitest');
        expect(detectTestFramework(JSON.stringify({ devDependencies: { jest: '^29' } }))).toBe('jest');
        expect(detectTestFramework(JSON.stringify({ devDependencies: { mocha: '^10' } }))).toBe('mocha');
        expect(detectTestFramework(JSON.stringify({ scripts: { test: 'node --test' } }))).toBe('node:test');
        expect(detectTestFramework('not json')).toBe('vitest');
        expect(detectTestFramework(undefined)).toBe('vitest');
    });

    it('suggests a test file next to the source file', () => {
        expect(testFileFor('/p/src/math.ts')).toEqual({ testPath: '/p/src/math.test.ts', moduleSpecifier: './math' });
    });
});
