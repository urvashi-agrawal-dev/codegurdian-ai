import { describe, it, expect } from 'vitest';
import { AIService } from '../ai/AIService';
import { CodeGuardianAI } from '../ai/CodeGuardianAI';
import { IssueRequestContext, TestGenerationContext } from '../ai/featureTypes';
import { FakeTransport, StaticConfig } from './helpers/fakes';

const issueContext: IssueRequestContext = {
    filePath: 'src/cart.js',
    languageId: 'javascript',
    issue: { message: "'item' is not defined.", source: 'eslint', code: 'no-undef', severity: 'high', line: 3, column: 10 },
    window: { startLine: 1, lines: ['// cart', 'function total(items) {', '  return item.reduce((s, x) => s + x.price, 0);', '}'] },
    imports: ["import { format } from './format';"]
};

function setup() {
    const transport = new FakeTransport();
    const ai = new CodeGuardianAI(new AIService(new StaticConfig(), { transportFactory: () => transport }));
    return { transport, ai };
}

describe('CodeGuardianAI.explainIssue', () => {
    it('sends the error, file, line and surrounding code, and returns the parsed explanation', async () => {
        const { transport, ai } = setup();
        transport.reply(JSON.stringify({
            summary: 'item is not defined', rootCause: 'Typo: item instead of items',
            whyItHappens: 'Undeclared variable', howToFix: 'Use items', prevention: ['Enable no-undef'], confidence: 0.9
        }));

        const { result, model } = await ai.explainIssue(issueContext);

        expect(result.rootCause).toContain('items');
        expect(model).toBe('fake-model');
        const prompt = transport.requests[0].request.user;
        expect(prompt).toContain('src/cart.js');
        expect(prompt).toContain("'item' is not defined.");
        expect(prompt).toContain('line 3, column 10');
        expect(prompt).toContain('>> 3 |   return item.reduce');
        expect(prompt).toContain("import { format } from './format';");
        expect(transport.requests[0].request.json).toBe(true);
    });

    it('surfaces invalid AI output as INVALID_RESPONSE', async () => {
        const { transport, ai } = setup();
        transport.reply('Sorry, I am not sure.');
        await expect(ai.explainIssue(issueContext)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });
});

describe('CodeGuardianAI.generateFix', () => {
    it('returns a fix for the reported lines', async () => {
        const { transport, ai } = setup();
        transport.reply(JSON.stringify({
            description: 'Use the items parameter', startLine: 3, endLine: 3,
            replacement: '  return items.reduce((s, x) => s + x.price, 0);', confidence: 0.95
        }));
        const { result } = await ai.generateFix(issueContext);
        expect(result.startLine).toBe(3);
        expect(result.replacement).toContain('items.reduce');
        expect(transport.requests[0].request.system).toContain('minimal');
    });

    it('refuses truncated fixes', async () => {
        const { transport, ai } = setup();
        transport.reply('{"startLine":3,"endLine":3,"replacement":"  return items', { truncated: true });
        await expect(ai.generateFix(issueContext)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });

    it('refuses fixes that point outside the code shown', async () => {
        const { transport, ai } = setup();
        transport.reply('{"startLine":40,"endLine":41,"replacement":"x"}');
        await expect(ai.generateFix(issueContext)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });

    it('propagates API failures unchanged', async () => {
        const { transport, ai } = setup();
        const { AIServiceError } = await import('../ai/types');
        transport.fail(new AIServiceError('AUTHENTICATION', 'bad key', { status: 401 }));
        await expect(ai.generateFix(issueContext)).rejects.toMatchObject({ code: 'AUTHENTICATION' });
    });
});

describe('CodeGuardianAI.generateTests', () => {
    const testContext: TestGenerationContext = {
        filePath: 'src/math.ts', languageId: 'typescript', framework: 'vitest',
        targetName: 'divide', targetCode: 'export function divide(a: number, b: number) { if (b === 0) throw new Error("x"); return a / b; }',
        exported: false, suggestedTestPath: './math.test.ts', moduleSpecifier: './math'
    };

    it('asks for normal, edge and error cases in the project framework and parses the result', async () => {
        const { transport, ai } = setup();
        transport.reply(JSON.stringify({
            framework: 'vitest',
            testCode: "import { describe, it, expect } from 'vitest';\nimport { divide } from './math';\ndescribe('divide', () => {\n  it('divides', () => expect(divide(6, 3)).toBe(2));\n  it('throws on zero', () => expect(() => divide(1, 0)).toThrow());\n});",
            testCases: [{ name: 'divides', kind: 'normal' }, { name: 'throws on zero', kind: 'error' }],
            notes: 'divide must be exported'
        }));
        const { result } = await ai.generateTests(testContext);
        expect(result.testCases.map(t => t.kind)).toEqual(['normal', 'error']);
        expect(result.testCode).toContain("from './math'");
        const prompt = transport.requests[0].request.user;
        expect(prompt).toContain('Vitest');
        expect(prompt).toContain("'./math'");
        expect(prompt).toContain('NOT exported');
        expect(transport.requests[0].request.system).toMatch(/edge cases/);
    });

    it('rejects output without test cases', async () => {
        const { transport, ai } = setup();
        transport.reply('{"framework":"vitest","testCode":"// nothing here"}');
        await expect(ai.generateTests(testContext)).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    });
});
