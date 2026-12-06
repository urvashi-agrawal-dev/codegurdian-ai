/** Inputs and outputs of the three AI features. All line numbers here are 1-based. */

export interface IssueSummary {
    message: string;
    source: string;
    code?: string;
    severity: string;
    line: number;
    column: number;
}

export interface CodeWindow {
    /** First line of `lines` in the file (1-based). */
    startLine: number;
    lines: string[];
}

export interface IssueRequestContext {
    filePath: string;
    languageId: string;
    issue: IssueSummary;
    window: CodeWindow;
    /** Import statements of the file, to help the model understand dependencies. */
    imports?: string[];
    /** Enclosing function/class source if known (may overlap the window). */
    enclosingSymbol?: string;
    /** Contents (truncated) of local files this file imports, as "File: path\n<code>". */
    relatedFiles?: string[];
}

export interface Explanation {
    summary: string;
    rootCause: string;
    whyItHappens: string;
    howToFix: string;
    prevention: string[];
    confidence: number;
}

export interface FixSuggestion {
    description: string;
    /** Range in the file to replace, 1-based and inclusive, inside the window sent. */
    startLine: number;
    endLine: number;
    replacement: string;
    confidence: number;
}

export type TestCaseKind = 'normal' | 'edge' | 'error';

export interface GeneratedTestCase {
    name: string;
    kind: TestCaseKind;
    description: string;
}

export type TestFramework = 'vitest' | 'jest' | 'mocha' | 'node:test';

export interface TestGenerationContext {
    filePath: string;
    languageId: string;
    framework: TestFramework;
    targetName: string;
    targetCode: string;
    /** Is the target exported? Affects how the test imports it. */
    exported: boolean;
    imports?: string[];
    /** Path the test file will be saved to, relative to the source file's folder (e.g. "./math.test.ts"). */
    suggestedTestPath: string;
    /** Import specifier from the test file to the source module (e.g. "./math"). */
    moduleSpecifier: string;
}

export interface GeneratedTests {
    framework: string;
    testCode: string;
    testCases: GeneratedTestCase[];
    notes: string;
}

export interface DocGenerationContext {
    filePath: string;
    languageId: string;
    targetName: string;
    targetCode: string;
    /** Leading whitespace of the target's first line, to indent the comment the same way. */
    indent: string;
}

export interface GeneratedDoc {
    docComment: string;
}
