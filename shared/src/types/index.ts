// Core Types
export interface CodeIssue {
  id: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  message: string;
  source: string;
  location: {
    file: string;
    line: number;
    column: number;
    endLine?: number;
    endColumn?: number;
  };
  issueCode?: string;
  category?: string;
}

export interface CodeContext {
  language: string;
  file: string;
  code: string;
  error?: {
    message: string;
    line: number;
    column: number;
    stack?: string;
  };
  relevantContext: string[];
  projectStructure: string[];
  imports: string[];
  symbols: string[];
}

// AI Provider Interface
export interface AIProvider {
  explainIssue(input: ExplainIssueInput): Promise<ExplainIssueOutput>;
  generateFix(input: GenerateFixInput): Promise<GenerateFixOutput>;
  generateTests(input: GenerateTestsInput): Promise<GenerateTestsOutput>;
  chat(input: ChatInput): Promise<ChatOutput>;
}

export interface ExplainIssueInput {
  issue: CodeIssue;
  context: CodeContext;
  additionalContext?: string;
}

export interface ExplainIssueOutput {
  title: string;
  severity: 'critical' | 'high' | 'medium' | 'low';
  rootCause: string;
  explanation: string;
  impact: string;
  evidence: string[];
  suggestedFix: string;
  confidence: number;
}

export interface GenerateFixInput {
  issue: CodeIssue;
  context: CodeContext;
  explanation?: ExplainIssueOutput;
}

export interface GenerateFixOutput {
  type: 'diff' | 'replacement';
  changes: CodeChange[];
  description: string;
  confidence: number;
}

export interface CodeChange {
  file: string;
  startLine: number;
  endLine: number;
  originalCode: string;
  newCode: string;
  description?: string;
}

export interface GenerateTestsInput {
  targetFunction: string;
  context: CodeContext;
  issue?: CodeIssue;
  testFramework?: 'vitest' | 'jest' | 'mocha';
}

export interface GenerateTestsOutput {
  testCode: string;
  testFile: string;
  description: string;
  testCases: TestCase[];
}

export interface TestCase {
  name: string;
  description: string;
  expectedBehavior: string;
}

export interface ChatInput {
  message: string;
  context: CodeContext;
  conversationHistory?: ChatMessage[];
}

export interface ChatOutput {
  message: string;
  confidence: number;
  suggestedActions?: string[];
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  timestamp: Date;
}

// Analysis Types
export interface AnalysisResult {
  issues: CodeIssue[];
  summary: AnalysisSummary;
  recommendations: string[];
}

export interface AnalysisSummary {
  totalFiles: number;
  totalIssues: number;
  criticalIssues: number;
  highIssues: number;
  mediumIssues: number;
  lowIssues: number;
  securityIssues: number;
  testsGenerated: number;
}

// Configuration Types
export interface CodeGuardianConfig {
  aiProvider: {
    type: 'openai' | 'custom';
    apiKey: string;
    baseUrl: string;
    model: string;
  };
  analysis: {
    enableRealTimeDiagnostics: boolean;
    enableRAG: boolean;
    maxFilesAnalyzed: number;
    maxContextSize: number;
  };
  privacy: {
    allowRepositoryContext: boolean;
    includeFileContents: boolean;
    includeProjectStructure: boolean;
  };
  testGeneration: {
    framework: 'vitest' | 'jest' | 'mocha';
    generateOnFix: boolean;
  };
}

// Database Types
export interface Project {
  id: string;
  name: string;
  path: string;
  language: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface DebuggingSession {
  id: string;
  projectId: string;
  startedAt: Date;
  completedAt?: Date;
  issuesDetected: number;
  issuesFixed: number;
  testsGenerated: number;
}

// GitHub Integration Types
export interface GitHubRepository {
  owner: string;
  repo: string;
  branch?: string;
}

export interface GitHubAnalysisResult extends AnalysisResult {
  repository: GitHubRepository;
  pullRequestUrl?: string;
  branchCreated?: string;
}