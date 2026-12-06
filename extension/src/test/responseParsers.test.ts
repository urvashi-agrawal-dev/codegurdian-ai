import { describe, it, expect } from 'vitest';
import { cleanReplacement, extractJsonObject, parseExplanation, parseFix, parseGeneratedTests } from '../ai/responseParsers';
import { AIServiceError } from '../ai/types';

const window = { startLine: 10, lines: ['function total(items) {', '  return item.reduce((s, x) => s + x, 0);', '}'] };

function errorOf(fn: () => unknown): AIServiceError {
    try {
        fn();
    } catch (error) {
        return error as AIServiceError;
    }
    throw new Error('expected error');
}

describe('extractJsonObject', () => {
    it('accepts plain JSON, fenced JSON and JSON with surrounding prose', () => {
        expect(extractJsonObject('{"a":1}')).toEqual({ a: 1 });
        expect(extractJsonObject('```json\n{"a":2}\n```')).toEqual({ a: 2 });
        expect(extractJsonObject('Here you go:\n{"a":3}\nHope that helps')).toEqual({ a: 3 });
    });

    it('rejects text without a JSON object', () => {
        const error = errorOf(() => extractJsonObject('I cannot help with that.'));
        expect(error).toBeInstanceOf(AIServiceError);
        expect(error.code).toBe('INVALID_RESPONSE');
        expect(errorOf(() => extractJsonObject('[1,2,3]')).code).toBe('INVALID_RESPONSE');
    });
});

describe('parseExplanation', () => {
    it('parses a complete explanation and normalises confidence', () => {
        const result = parseExplanation(JSON.stringify({
            summary: 'item is undefined', rootCause: 'typo', whyItHappens: 'scope', howToFix: 'use items',
            prevention: ['enable no-undef', '', 42], confidence: 85
        }));
        expect(result.summary).toBe('item is undefined');
        expect(result.prevention).toEqual(['enable no-undef']);
        expect(result.confidence).toBe(0.85);
    });

    it('rejects explanations missing required fields', () => {
        expect(errorOf(() => parseExplanation('{"summary":"x","rootCause":""}')).code).toBe('INVALID_RESPONSE');
    });

    it('accepts prevention as a single string and defaults confidence', () => {
        const result = parseExplanation('{"summary":"a","rootCause":"b","howToFix":"c","prevention":"lint"}');
        expect(result.prevention).toEqual(['lint']);
        expect(result.confidence).toBe(0.5);
    });
});

describe('parseFix', () => {
    it('parses a valid fix inside the window', () => {
        const fix = parseFix(JSON.stringify({
            description: 'Use the items parameter', startLine: 11, endLine: 11,
            replacement: '  return items.reduce((s, x) => s + x, 0);', confidence: 0.9
        }), window);
        expect(fix).toMatchObject({ startLine: 11, endLine: 11, confidence: 0.9 });
        expect(fix.replacement).toContain('items.reduce');
    });

    it('rejects fixes outside the lines the model was shown', () => {
        const error = errorOf(() => parseFix('{"startLine":1,"endLine":2,"replacement":"x"}', window));
        expect(error.code).toBe('INVALID_RESPONSE');
        expect(error.message).toContain('outside');
    });

    it('rejects missing line numbers, missing replacement and inverted ranges', () => {
        expect(errorOf(() => parseFix('{"replacement":"x"}', window)).code).toBe('INVALID_RESPONSE');
        expect(errorOf(() => parseFix('{"startLine":11,"endLine":11}', window)).code).toBe('INVALID_RESPONSE');
        expect(errorOf(() => parseFix('{"startLine":12,"endLine":11,"replacement":"x"}', window)).code).toBe('INVALID_RESPONSE');
    });

    it('rejects a "fix" that changes nothing', () => {
        const same = JSON.stringify({ startLine: 11, endLine: 11, replacement: window.lines[1] + '   ' });
        expect(errorOf(() => parseFix(same, window)).message).toContain('does not change');
    });

    it('strips code fences and copied line numbers from the replacement', () => {
        expect(cleanReplacement('```js\nconst a = 1;\n```')).toBe('const a = 1;');
        expect(cleanReplacement('>> 11 | return items;\n   12 | }')).toBe('return items;\n}');
        expect(cleanReplacement('const x = a | b;')).toBe('const x = a | b;');
    });
});

describe('parseGeneratedTests', () => {
    it('parses test code and test cases', () => {
        const tests = parseGeneratedTests(JSON.stringify({
            framework: 'vitest',
            testCode: "import { it, expect } from 'vitest';\nit('adds', () => expect(1).toBe(1));",
            testCases: [{ name: 'adds', kind: 'normal', description: 'd' }, { name: 'x', kind: 'weird' }, null],
            notes: 'export total'
        }));
        expect(tests.framework).toBe('vitest');
        expect(tests.testCode.endsWith('\n')).toBe(true);
        expect(tests.testCases).toEqual([
            { name: 'adds', kind: 'normal', description: 'd' },
            { name: 'x', kind: 'normal', description: '' }
        ]);
    });

    it('rejects responses without any test cases in the code', () => {
        expect(errorOf(() => parseGeneratedTests('{"testCode":"console.log(1)"}')).code).toBe('INVALID_RESPONSE');
        expect(errorOf(() => parseGeneratedTests('{"framework":"jest"}')).code).toBe('INVALID_RESPONSE');
    });
});
