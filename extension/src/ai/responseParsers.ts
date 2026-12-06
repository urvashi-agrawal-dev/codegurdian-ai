import { AIServiceError } from './types';
import { CodeWindow, Explanation, FixSuggestion, GeneratedDoc, GeneratedTestCase, GeneratedTests, TestCaseKind } from './featureTypes';

/**
 * Extract the first JSON object from model output. Models sometimes wrap JSON in
 * ```json fences or add a sentence before it, so be forgiving about the wrapper
 * but strict about the content.
 */
export function extractJsonObject(text: string): Record<string, unknown> {
    const candidates: string[] = [];
    const trimmed = text.trim();
    candidates.push(trimmed);

    const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    if (fence) {
        candidates.push(fence[1].trim());
    }
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first !== -1 && last > first) {
        candidates.push(trimmed.slice(first, last + 1));
    }

    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                return parsed as Record<string, unknown>;
            }
        } catch {
            // try next candidate
        }
    }
    throw new AIServiceError('INVALID_RESPONSE', 'The AI response was not in the expected JSON format. Please try again.');
}

function requireString(obj: Record<string, unknown>, key: string, what: string): string {
    const value = obj[key];
    if (typeof value !== 'string' || !value.trim()) {
        throw new AIServiceError('INVALID_RESPONSE', `The AI ${what} is incomplete (missing "${key}"). Please try again.`);
    }
    return value.trim();
}

function optionalString(obj: Record<string, unknown>, key: string): string {
    const value = obj[key];
    return typeof value === 'string' ? value.trim() : '';
}

function confidenceOf(obj: Record<string, unknown>): number {
    const value = Number(obj.confidence);
    if (!Number.isFinite(value)) {
        return 0.5;
    }
    // Accept 0-1 or 0-100 scales.
    const normalised = value > 1 ? value / 100 : value;
    return Math.min(1, Math.max(0, normalised));
}

export function parseExplanation(text: string): Explanation {
    const obj = extractJsonObject(text);
    const prevention = Array.isArray(obj.prevention)
        ? obj.prevention.filter((tip): tip is string => typeof tip === 'string' && tip.trim().length > 0).map(t => t.trim())
        : typeof obj.prevention === 'string' && obj.prevention.trim() ? [obj.prevention.trim()] : [];
    return {
        summary: requireString(obj, 'summary', 'explanation'),
        rootCause: requireString(obj, 'rootCause', 'explanation'),
        whyItHappens: optionalString(obj, 'whyItHappens'),
        howToFix: requireString(obj, 'howToFix', 'explanation'),
        prevention,
        confidence: confidenceOf(obj)
    };
}

/** Remove markdown fences and "  12 | " line-number prefixes a model may have copied from the prompt. */
export function cleanReplacement(code: string): string {
    let result = code.replace(/\r\n/g, '\n');
    const fence = /^\s*```[a-zA-Z]*\n([\s\S]*?)\n?```\s*$/.exec(result);
    if (fence) {
        result = fence[1];
    }
    const lines = result.split('\n');
    const numbered = /^(?:>>|\s\s)?\s*\d+\s\|\s?/;
    if (lines.length > 0 && lines.every(line => line.trim() === '' || numbered.test(line))) {
        result = lines.map(line => line.replace(numbered, '')).join('\n');
    }
    return result;
}

export function parseFix(text: string, window: CodeWindow): FixSuggestion {
    const obj = extractJsonObject(text);
    const startLine = Number(obj.startLine);
    const endLine = Number(obj.endLine);
    const windowEnd = window.startLine + window.lines.length - 1;

    if (!Number.isInteger(startLine) || !Number.isInteger(endLine)) {
        throw new AIServiceError('INVALID_RESPONSE', 'The AI fix did not say which lines to change. Please try again.');
    }
    if (startLine > endLine || startLine < window.startLine || endLine > windowEnd) {
        throw new AIServiceError('INVALID_RESPONSE',
            `The AI fix targets lines ${startLine}-${endLine}, outside the code it was shown (${window.startLine}-${windowEnd}). It was not applied.`);
    }
    if (typeof obj.replacement !== 'string') {
        throw new AIServiceError('INVALID_RESPONSE', 'The AI fix is missing the replacement code. Please try again.');
    }

    const replacement = cleanReplacement(obj.replacement);
    const original = window.lines.slice(startLine - window.startLine, endLine - window.startLine + 1).join('\n');
    if (replacement.replace(/\s+$/g, '') === original.replace(/\s+$/g, '')) {
        throw new AIServiceError('INVALID_RESPONSE', 'The AI suggested a "fix" that does not change the code. Please try again.');
    }

    return {
        description: optionalString(obj, 'description') || 'AI-suggested fix',
        startLine,
        endLine,
        replacement,
        confidence: confidenceOf(obj)
    };
}

const KINDS: TestCaseKind[] = ['normal', 'edge', 'error'];

export function parseGeneratedTests(text: string): GeneratedTests {
    const obj = extractJsonObject(text);
    const testCode = cleanReplacement(requireString(obj, 'testCode', 'test file'));
    if (!/\b(it|test)\s*\(/.test(testCode)) {
        throw new AIServiceError('INVALID_RESPONSE', 'The AI response does not contain any test cases. Please try again.');
    }

    const testCases: GeneratedTestCase[] = Array.isArray(obj.testCases)
        ? obj.testCases
            .filter((tc): tc is Record<string, unknown> => Boolean(tc) && typeof tc === 'object')
            .map(tc => ({
                name: typeof tc.name === 'string' ? tc.name : 'unnamed test',
                kind: KINDS.includes(tc.kind as TestCaseKind) ? tc.kind as TestCaseKind : 'normal',
                description: typeof tc.description === 'string' ? tc.description : ''
            }))
        : [];

    return {
        framework: optionalString(obj, 'framework') || 'unknown',
        testCode: testCode.endsWith('\n') ? testCode : `${testCode}\n`,
        testCases,
        notes: optionalString(obj, 'notes')
    };
}

/** Validate a generated doc comment and re-indent it to match the target. */
export function parseDocComment(text: string, indent = ''): GeneratedDoc {
    const obj = extractJsonObject(text);
    const raw = cleanReplacement(requireString(obj, 'docComment', 'documentation'));
    const trimmed = raw.trim();
    if (!trimmed.startsWith('/**') || !trimmed.endsWith('*/') || trimmed.indexOf('*/') !== trimmed.length - 2) {
        throw new AIServiceError('INVALID_RESPONSE', 'The AI did not return a single /** ... */ documentation comment. Please try again.');
    }
    const lines = trimmed.split('\n').map((line, i) => {
        const content = line.trim();
        return i === 0 ? `${indent}${content}` : `${indent} ${content}`;
    });
    return { docComment: lines.join('\n') };
}
