import { AIService } from './AIService';
import { AIServiceError } from './types';
import { DocGenerationContext, Explanation, FixSuggestion, GeneratedDoc, GeneratedTests, IssueRequestContext, TestGenerationContext } from './featureTypes';
import {
    DOCS_SYSTEM_PROMPT, EXPLAIN_SYSTEM_PROMPT, FIX_SYSTEM_PROMPT, TESTS_SYSTEM_PROMPT,
    buildDocsPrompt, buildExplainPrompt, buildFixPrompt, buildTestsPrompt, withFeedbackHint
} from './prompts';
import { parseDocComment, parseExplanation, parseFix, parseGeneratedTests } from './responseParsers';

export interface FeatureResult<T> {
    result: T;
    model: string;
}

/** The three AI features. Pure logic: no VS Code APIs. */
export class CodeGuardianAI {
    constructor(private readonly service: AIService) {}

    async explainIssue(context: IssueRequestContext, signal?: AbortSignal): Promise<FeatureResult<Explanation>> {
        const response = await this.service.complete({
            system: EXPLAIN_SYSTEM_PROMPT,
            user: buildExplainPrompt(context),
            maxTokens: 2000,
            json: true,
            signal
        });
        return { result: parseExplanation(response.text), model: response.model };
    }

    async generateFix(context: IssueRequestContext, signal?: AbortSignal, feedbackHint?: string): Promise<FeatureResult<FixSuggestion>> {
        const response = await this.service.complete({
            system: FIX_SYSTEM_PROMPT,
            user: withFeedbackHint(buildFixPrompt(context), feedbackHint),
            maxTokens: 4000,
            json: true,
            signal
        });
        if (response.truncated) {
            throw new AIServiceError('INVALID_RESPONSE', 'The AI fix was cut off before it finished, so it was not shown. Please try again.');
        }
        return { result: parseFix(response.text, context.window), model: response.model };
    }

    async generateTests(context: TestGenerationContext, signal?: AbortSignal): Promise<FeatureResult<GeneratedTests>> {
        const response = await this.service.complete({
            system: TESTS_SYSTEM_PROMPT,
            user: buildTestsPrompt(context),
            maxTokens: 8000,
            json: true,
            signal
        });
        if (response.truncated) {
            throw new AIServiceError('INVALID_RESPONSE', 'The generated tests were cut off before they finished. Try a smaller function.');
        }
        return { result: parseGeneratedTests(response.text), model: response.model };
    }

    async generateDocs(context: DocGenerationContext, signal?: AbortSignal): Promise<FeatureResult<GeneratedDoc>> {
        const response = await this.service.complete({
            system: DOCS_SYSTEM_PROMPT,
            user: buildDocsPrompt(context),
            maxTokens: 1500,
            json: true,
            signal
        });
        if (response.truncated) {
            throw new AIServiceError('INVALID_RESPONSE', 'The documentation comment was cut off. Please try again.');
        }
        return { result: parseDocComment(response.text, context.indent), model: response.model };
    }
}
