import { Explanation, FixSuggestion, GeneratedTests, IssueSummary } from '../ai/featureTypes';
import { AIErrorCode } from '../ai/types';

export type PanelState =
    | { kind: 'idle' }
    | { kind: 'loading'; title: string; detail?: string }
    | { kind: 'explanation'; file: string; issue: IssueSummary; explanation: Explanation; model: string; rated?: 'helpful' | 'notHelpful' }
    | {
        kind: 'fix'; file: string; issue: IssueSummary; fix: FixSuggestion; original: string; model: string;
        fixId: number; status: 'pending' | 'applied' | 'rejected' | 'stale' | 'failed';
    }
    | { kind: 'tests'; file: string; targetName: string; tests: GeneratedTests; model: string; framework: string; savedPath?: string }
    | { kind: 'error'; title: string; message: string; code?: AIErrorCode };

export interface PanelIssue {
    index: number;
    line: number;
    message: string;
    severity: string;
    source: string;
}

export interface PanelSessionInfo {
    explanations: number;
    fixesApplied: number;
    fixesRejected: number;
    testsGenerated: number;
    docsGenerated: number;
    /** Fix acceptance across all sessions, 0..1, if any fix was reviewed. */
    acceptanceRate?: number;
}

export interface PanelInfo {
    providerLabel: string;
    model: string;
    keySource: string;
    activeFile?: string;
    issues: PanelIssue[];
    session?: PanelSessionInfo;
}

/** Messages the webview can send back to the extension. */
export type PanelMessage =
    | { type: 'explainIssue'; index: number }
    | { type: 'fixIssue'; index: number }
    | { type: 'revealIssue'; index: number }
    | { type: 'generateTests' }
    | { type: 'analyzeFile' }
    | { type: 'applyFix'; fixId: number }
    | { type: 'rejectFix'; fixId: number }
    | { type: 'showDiff' }
    | { type: 'saveTests' }
    | { type: 'setApiKey' }
    | { type: 'selectProvider' }
    | { type: 'openSettings' }
    | { type: 'generateDocs' }
    | { type: 'rateHelpful' }
    | { type: 'rateNotHelpful' }
    | { type: 'showSummary' }
    | { type: 'dismiss' };

const VALID_TYPES = new Set([
    'explainIssue', 'fixIssue', 'revealIssue', 'generateTests', 'analyzeFile', 'applyFix', 'rejectFix',
    'showDiff', 'saveTests', 'setApiKey', 'selectProvider', 'openSettings', 'dismiss',
    'generateDocs', 'rateHelpful', 'rateNotHelpful', 'showSummary'
]);

/** Validate untrusted messages from the webview. */
export function parsePanelMessage(raw: unknown): PanelMessage | undefined {
    if (!raw || typeof raw !== 'object') {
        return undefined;
    }
    const msg = raw as Record<string, unknown>;
    if (typeof msg.type !== 'string' || !VALID_TYPES.has(msg.type)) {
        return undefined;
    }
    for (const key of ['index', 'fixId']) {
        if (key in msg && !(Number.isInteger(msg[key]) && (msg[key] as number) >= 0)) {
            return undefined;
        }
    }
    if (['explainIssue', 'fixIssue', 'revealIssue'].includes(msg.type) && !Number.isInteger(msg.index)) {
        return undefined;
    }
    if (['applyFix', 'rejectFix'].includes(msg.type) && !Number.isInteger(msg.fixId)) {
        return undefined;
    }
    return msg as unknown as PanelMessage;
}
