import { DocGenerationContext, IssueRequestContext, TestGenerationContext } from './featureTypes';

const MAX_IMPORTS = 30;
const MAX_RELATED_FILES = 3;

export function formatWindow(context: IssueRequestContext): string {
    const { startLine, lines } = context.window;
    const width = String(startLine + lines.length - 1).length;
    return lines
        .map((text, index) => {
            const lineNo = startLine + index;
            const marker = lineNo === context.issue.line ? '>>' : '  ';
            return `${marker} ${String(lineNo).padStart(width, ' ')} | ${text}`;
        })
        .join('\n');
}

function describeIssue(context: IssueRequestContext): string {
    const issue = context.issue;
    const parts = [
        `File: ${context.filePath} (language: ${context.languageId})`,
        `Error message: ${issue.message}`,
        `Reported by: ${issue.source}${issue.code ? ` (rule/code: ${issue.code})` : ''}`,
        `Severity: ${issue.severity}`,
        `Location: line ${issue.line}, column ${issue.column}`
    ];
    if (context.imports && context.imports.length > 0) {
        parts.push(`Imports in this file:\n${context.imports.slice(0, MAX_IMPORTS).join('\n')}`);
    }
    parts.push(`Code around the error (the line marked ">>" is where the error was reported; numbers are file line numbers):\n\`\`\`\n${formatWindow(context)}\n\`\`\``);
    if (context.enclosingSymbol) {
        parts.push(`Enclosing function or class:\n\`\`\`\n${context.enclosingSymbol}\n\`\`\``);
    }
    if (context.relatedFiles && context.relatedFiles.length > 0) {
        parts.push(`Related project files imported by this file (for context only, do not edit them):\n${context.relatedFiles
            .slice(0, MAX_RELATED_FILES).map(f => `\`\`\`\n${f}\n\`\`\``).join('\n')}`);
    }
    return parts.join('\n\n');
}

export const EXPLAIN_SYSTEM_PROMPT = `You are CodeGuardian, a patient senior JavaScript/TypeScript engineer who explains errors to developers, including students.
Explain the specific error in the code you are given, in simple language. Refer to the actual variable, function and line names in the code.
Respond with one JSON object only, no markdown fences, with exactly these keys:
{
  "summary": "one sentence saying what is wrong",
  "rootCause": "the underlying cause in this code",
  "whyItHappens": "why JavaScript/TypeScript or the tool reports this, in plain words",
  "howToFix": "concrete steps to fix it in this code",
  "prevention": ["2 to 4 short tips to avoid similar errors"],
  "confidence": 0.0 to 1.0
}`;

export function buildExplainPrompt(context: IssueRequestContext): string {
    return `Explain this error.\n\n${describeIssue(context)}`;
}

export const FIX_SYSTEM_PROMPT = `You are CodeGuardian, an expert JavaScript/TypeScript engineer who writes minimal, correct fixes.
Fix the specific error you are given. Change as few lines as possible, keep the existing style and indentation, and do not rename unrelated code.
You may only replace a contiguous range of the numbered lines you were shown.
Respond with one JSON object only, no markdown fences, with exactly these keys:
{
  "description": "one or two sentences describing the change",
  "startLine": first file line number to replace (integer, from the numbered code),
  "endLine": last file line number to replace (integer, inclusive),
  "replacement": "the complete new source text for lines startLine..endLine, without line numbers or '>>' markers",
  "confidence": 0.0 to 1.0
}
If the error cannot be fixed inside the shown lines, still choose the best range in them and explain the limitation in "description".`;

export function buildFixPrompt(context: IssueRequestContext): string {
    return `Fix this error.\n\n${describeIssue(context)}`;
}

export const TESTS_SYSTEM_PROMPT = `You are CodeGuardian, an expert in automated testing for JavaScript and TypeScript.
Write a complete, runnable unit test file for the function or code you are given.
Cover normal cases, edge cases (empty values, boundaries, unusual input) and error cases (invalid input, thrown errors) where they apply.
Base every expected value on what the code actually does; if the code has a bug, write the test for the correct intended behaviour and say so in "notes".
Do not call real networks, databases or file systems; mock them if the code uses them.
Respond with one JSON object only, no markdown fences, with exactly these keys:
{
  "framework": "the test framework you used",
  "testCode": "the full contents of the test file",
  "testCases": [ { "name": "test name as written in the file", "kind": "normal" | "edge" | "error", "description": "what it checks" } ],
  "notes": "anything the developer should know, e.g. assumptions or exports that must be added"
}`;

const FRAMEWORK_HINTS: Record<string, string> = {
    vitest: `Use Vitest: import { describe, it, expect, vi } from 'vitest';`,
    jest: 'Use Jest with its global describe/it/expect (no import needed for them).',
    mocha: `Use Mocha with Node's assert: import assert from 'node:assert/strict'; and describe/it globals.`,
    'node:test': `Use Node's built-in runner: import { describe, it } from 'node:test'; import assert from 'node:assert/strict';`
};

export function buildTestsPrompt(context: TestGenerationContext): string {
    const parts = [
        `Write tests for "${context.targetName}" from ${context.filePath} (language: ${context.languageId}).`,
        FRAMEWORK_HINTS[context.framework] ?? FRAMEWORK_HINTS.vitest,
        `The test file will be saved as ${context.suggestedTestPath}; import the code under test from '${context.moduleSpecifier}'.`,
        context.exported
            ? `"${context.targetName}" is exported from that module.`
            : `"${context.targetName}" is NOT exported yet. Import it as if it were a named export and mention in "notes" that the developer must export it.`
    ];
    if (context.imports && context.imports.length > 0) {
        parts.push(`The source file imports:\n${context.imports.slice(0, MAX_IMPORTS).join('\n')}`);
    }
    parts.push(`Code under test:\n\`\`\`\n${context.targetCode}\n\`\`\``);
    return parts.join('\n\n');
}

export const DOCS_SYSTEM_PROMPT = `You are CodeGuardian, a senior engineer who writes clear JSDoc/TSDoc comments.
Write one documentation comment for the function or class you are given: a one-sentence summary, then @param for every parameter, @returns when it returns a value, and @throws for errors it throws. Describe behaviour, not implementation details. Do not invent parameters.
Respond with one JSON object only, no markdown fences: { "docComment": "the complete /** ... */ comment" }`;

export function buildDocsPrompt(context: DocGenerationContext): string {
    return `Document "${context.targetName}" from ${context.filePath} (language: ${context.languageId}).\n\n\`\`\`\n${context.targetCode}\n\`\`\``;
}

/** Hint appended to the fix prompt from developer feedback (see SessionTracker.feedbackHint). */
export function withFeedbackHint(prompt: string, hint: string | undefined): string {
    return hint ? `${prompt}\n\nNote: ${hint}` : prompt;
}
