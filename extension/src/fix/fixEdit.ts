import { CodeWindow, FixSuggestion } from '../ai/featureTypes';
import { splitLines } from '../context/codeContext';

/**
 * Pure helpers that turn an AI FixSuggestion into a concrete edit, and refuse
 * to produce one when the document no longer matches what the AI was shown.
 */

export interface FixEdit {
    /** 0-based inclusive line range to replace (whole lines). */
    startLine0: number;
    endLine0: number;
    originalText: string;
    newText: string;
}

export class StaleFixError extends Error {
    constructor() {
        super('The file changed after the fix was generated. Request a new fix.');
        this.name = 'StaleFixError';
    }
}

/** Check that the lines the AI saw are still the lines in the document. */
export function windowStillMatches(documentText: string, window: CodeWindow): boolean {
    const lines = splitLines(documentText);
    return window.lines.every((line, i) => lines[window.startLine - 1 + i] === line);
}

export function computeFixEdit(documentText: string, window: CodeWindow, fix: FixSuggestion): FixEdit {
    if (!windowStillMatches(documentText, window)) {
        throw new StaleFixError();
    }
    const lines = splitLines(documentText);
    const startLine0 = fix.startLine - 1;
    const endLine0 = fix.endLine - 1;
    if (startLine0 < 0 || endLine0 >= lines.length || startLine0 > endLine0) {
        throw new StaleFixError();
    }
    return {
        startLine0,
        endLine0,
        originalText: lines.slice(startLine0, endLine0 + 1).join('\n'),
        newText: fix.replacement.replace(/\n$/, '')
    };
}

/** The whole document after the edit, used for the side-by-side diff preview. */
export function applyFixEditToText(documentText: string, edit: FixEdit): string {
    const eol = documentText.includes('\r\n') ? '\r\n' : '\n';
    const lines = splitLines(documentText);
    const replacement = edit.newText === '' ? [] : edit.newText.split('\n');
    lines.splice(edit.startLine0, edit.endLine0 - edit.startLine0 + 1, ...replacement);
    return lines.join(eol);
}
