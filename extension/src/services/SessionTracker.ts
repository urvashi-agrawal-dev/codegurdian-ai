/**
 * Tracks what happened in this debugging session and keeps long-term developer
 * feedback (fixes accepted/rejected, explanations rated). Pure logic plus a tiny
 * storage interface, so it is unit tested without VS Code.
 */

export type SessionEventKind =
    | 'explanation' | 'fixProposed' | 'fixApplied' | 'fixRejected'
    | 'testsGenerated' | 'testsSaved' | 'docsGenerated' | 'aiError'
    | 'explanationHelpful' | 'explanationNotHelpful';

export interface SessionEvent {
    kind: SessionEventKind;
    at: string;
    file?: string;
    line?: number;
    detail?: string;
}

export interface FeedbackStats {
    fixesApplied: number;
    fixesRejected: number;
    explanationsHelpful: number;
    explanationsNotHelpful: number;
}

export interface KeyValueStore {
    get<T>(key: string, defaultValue: T): T;
    update(key: string, value: unknown): Thenable<void> | Promise<void>;
}

const FEEDBACK_KEY = 'codeguardian.feedback';
const EMPTY_FEEDBACK: FeedbackStats = { fixesApplied: 0, fixesRejected: 0, explanationsHelpful: 0, explanationsNotHelpful: 0 };

export class SessionTracker {
    readonly startedAt = new Date();
    private readonly events: SessionEvent[] = [];
    private readonly issuesSeen = new Map<string, number>();
    private listeners: Array<() => void> = [];

    constructor(private readonly store?: KeyValueStore, private readonly now: () => Date = () => new Date()) {}

    onDidChange(listener: () => void): { dispose(): void } {
        this.listeners.push(listener);
        return { dispose: () => { this.listeners = this.listeners.filter(l => l !== listener); } };
    }

    record(kind: SessionEventKind, info: Omit<SessionEvent, 'kind' | 'at'> = {}): void {
        this.events.push({ kind, at: this.now().toISOString(), ...info });
        const feedbackField: Partial<Record<SessionEventKind, keyof FeedbackStats>> = {
            fixApplied: 'fixesApplied',
            fixRejected: 'fixesRejected',
            explanationHelpful: 'explanationsHelpful',
            explanationNotHelpful: 'explanationsNotHelpful'
        };
        const field = feedbackField[kind];
        if (field && this.store) {
            const stats = { ...EMPTY_FEEDBACK, ...this.store.get<FeedbackStats>(FEEDBACK_KEY, EMPTY_FEEDBACK) };
            stats[field]++;
            void this.store.update(FEEDBACK_KEY, stats);
        }
        this.listeners.forEach(l => l());
    }

    /** Remember how many issues each file currently has (latest analysis wins). */
    recordIssues(file: string, count: number): void {
        this.issuesSeen.set(file, count);
    }

    count(kind: SessionEventKind): number {
        return this.events.filter(e => e.kind === kind).length;
    }

    getEvents(): readonly SessionEvent[] {
        return this.events;
    }

    getFeedback(): FeedbackStats {
        return { ...EMPTY_FEEDBACK, ...(this.store?.get<FeedbackStats>(FEEDBACK_KEY, EMPTY_FEEDBACK) ?? EMPTY_FEEDBACK) };
    }

    /** Share of reviewed AI fixes the developer accepted (all sessions), or undefined if none reviewed. */
    fixAcceptanceRate(): number | undefined {
        const f = this.getFeedback();
        const total = f.fixesApplied + f.fixesRejected;
        return total === 0 ? undefined : f.fixesApplied / total;
    }

    /**
     * A short instruction added to fix prompts when the developer has rejected
     * most previous fixes, so later suggestions stay smaller.
     */
    feedbackHint(): string | undefined {
        const f = this.getFeedback();
        const total = f.fixesApplied + f.fixesRejected;
        if (total >= 3 && f.fixesRejected / total >= 0.5) {
            return `The developer rejected ${f.fixesRejected} of the last ${total} suggested fixes. Keep this fix especially small and avoid style changes.`;
        }
        return undefined;
    }

    totalOpenIssues(): number {
        let total = 0;
        this.issuesSeen.forEach(n => (total += n));
        return total;
    }

    summaryMarkdown(): string {
        const minutes = Math.max(0, Math.round((this.now().getTime() - this.startedAt.getTime()) / 60000));
        const f = this.getFeedback();
        const rate = this.fixAcceptanceRate();
        const lines = [
            '# CodeGuardian debugging session summary',
            '',
            `Started ${this.startedAt.toLocaleString()} (${minutes} min ago).`,
            '',
            '| Activity | Count |',
            '|---|---|',
            `| Files analysed | ${this.issuesSeen.size} |`,
            `| Open issues in analysed files | ${this.totalOpenIssues()} |`,
            `| AI explanations | ${this.count('explanation')} |`,
            `| AI fixes suggested | ${this.count('fixProposed')} |`,
            `| Fixes applied | ${this.count('fixApplied')} |`,
            `| Fixes rejected | ${this.count('fixRejected')} |`,
            `| Test files generated | ${this.count('testsGenerated')} |`,
            `| Test files saved | ${this.count('testsSaved')} |`,
            `| Documentation comments generated | ${this.count('docsGenerated')} |`,
            `| AI errors | ${this.count('aiError')} |`,
            '',
            '## Developer feedback (all sessions)',
            '',
            `- Fixes applied: ${f.fixesApplied}, rejected: ${f.fixesRejected}${rate === undefined ? '' : ` (acceptance ${Math.round(rate * 100)}%)`}`,
            `- Explanations rated helpful: ${f.explanationsHelpful}, not helpful: ${f.explanationsNotHelpful}`
        ];
        const fixes = this.events.filter(e => e.kind === 'fixApplied');
        if (fixes.length > 0) {
            lines.push('', '## Fixes applied this session', '');
            fixes.forEach(e => lines.push(`- ${e.file ?? 'file'}:${e.line ?? '?'} — ${e.detail ?? ''}`));
        }
        return lines.join('\n') + '\n';
    }
}
