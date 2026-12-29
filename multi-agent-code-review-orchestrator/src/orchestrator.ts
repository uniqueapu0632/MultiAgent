import { query } from '@anthropic-ai/claude-agent-sdk';
import { ReviewReport, ReviewReportSchema, ReviewReportJSONSchema } from './types/report-types.js';
import { mcpServersConfig } from './config/mcp.config.js';
import { codeQualityAnalyzer, testCoverageAnalyzer, refactoringSuggester } from './agents/index.js';
import { buildOrchestratorPrompt } from './prompts/index.js';
import { RateLimiter, withRetry, withTimeout, ReviewError, ErrorCodes } from './utils/index.js';
import type { RateLimiterConfig } from './utils/rate-limiter.js';

/**
 * Orchestrator configuration options
 */
export interface OrchestratorOptions {
  /** Model name; defaults to ANTHROPIC_MODEL */
  model?: string;
  /** Maximum agentic turns for the whole review */
  maxTurns?: number;
  /** Directory that contains .claude/skills; defaults to PROJECT_ROOT */
  projectRoot?: string;
  /** Custom rate limits */
  rateLimit?: Partial<RateLimiterConfig>;
  /** Overall timeout for one review attempt in ms (default 15 minutes) */
  timeoutMs?: number;
  /** Total attempts for a failing review (default 2) */
  maxRetries?: number;
}

const ALLOWED_TOOLS = [
  'Task', // spawns subagents
  'Skill',
  'Read',
  'Grep',
  'Glob',
  'mcp__github__get_pull_request',
  'mcp__github__get_pull_request_files',
  'mcp__github__get_file_contents',
  'mcp__eslint__lint-files'
];

/**
 * Main Code Review Orchestrator
 * Coordinates subagents to analyze pull requests and generate comprehensive reports
 */
export class CodeReviewOrchestrator {
  private readonly model: string;
  private readonly maxTurns: number;
  private readonly projectRoot: string;
  private readonly rateLimiter: RateLimiter;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;

  constructor(options: OrchestratorOptions = {}) {
    const model = options.model ?? process.env.ANTHROPIC_MODEL;
    if (!model) {
      throw new ReviewError(
        'ANTHROPIC_MODEL is not set. Add it to .env or pass options.model.',
        ErrorCodes.INVALID_CONFIG
      );
    }
    this.model = model;
    this.maxTurns = options.maxTurns ?? 60;
    this.projectRoot = options.projectRoot ?? process.env.PROJECT_ROOT ?? process.cwd();
    this.rateLimiter = new RateLimiter(options.rateLimit);
    this.timeoutMs = options.timeoutMs ?? 15 * 60 * 1000;
    this.maxRetries = options.maxRetries ?? 2;
  }

  /**
   * Review a pull request using parallel subagent analysis.
   * The run is rate limited, wrapped in a timeout, and retried on failure.
   */
  async reviewPullRequest(owner: string, repo: string, prNumber: number): Promise<ReviewReport> {
    const startedAt = Date.now();

    await this.rateLimiter.acquire(50000);
    try {
      const report = await withRetry(
        async () => {
          // One controller per attempt so a timed-out attempt really stops
          const controller = new AbortController();
          try {
            return await withTimeout(
              () => this.runReview(owner, repo, prNumber, controller),
              this.timeoutMs,
              `Review of ${owner}/${repo}#${prNumber} timed out`
            );
          } catch (error) {
            controller.abort();
            throw error;
          }
        },
        this.maxRetries,
        2000
      );

      return {
        ...report,
        metadata: {
          ...report.metadata,
          analyzedAt: new Date().toISOString(),
          duration: Date.now() - startedAt
        }
      };
    } finally {
      this.rateLimiter.release();
    }
  }

  /** One attempt: run the agents and validate the structured output. */
  private async runReview(
    owner: string,
    repo: string,
    prNumber: number,
    controller: AbortController
  ): Promise<ReviewReport> {
    let structured: unknown;

    for await (const message of query({
      prompt: buildOrchestratorPrompt(owner, repo, prNumber),
      options: {
        model: this.model,
        cwd: this.projectRoot,
        settingSources: ['project'], // loads .claude/skills from the project
        maxTurns: this.maxTurns,
        permissionMode: 'bypassPermissions', // unattended CI/CD use
        allowedTools: ALLOWED_TOOLS,
        mcpServers: mcpServersConfig,
        abortController: controller,
        agents: {
          'code-quality-analyzer': codeQualityAnalyzer,
          'test-coverage-analyzer': testCoverageAnalyzer,
          'refactoring-suggester': refactoringSuggester
        },
        outputFormat: { type: 'json_schema', schema: ReviewReportJSONSchema }
      }
    })) {
      if (message.type !== 'result') continue;

      if (message.subtype !== 'success') {
        throw new ReviewError(
          `Review failed for ${owner}/${repo}#${prNumber}: ${message.subtype}`,
          ErrorCodes.AGENT_FAILED,
          { subtype: message.subtype }
        );
      }
      structured = message.structured_output;
    }

    if (structured === undefined) {
      throw new ReviewError(
        'The review finished without structured output.',
        ErrorCodes.STRUCTURED_OUTPUT_FAILED
      );
    }

    const parsed = ReviewReportSchema.safeParse(structured);
    if (!parsed.success) {
      const details = parsed.error.issues
        .slice(0, 5)
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ');
      throw new ReviewError(
        `Report did not match the ReviewReport schema: ${details}`,
        ErrorCodes.VALIDATION_FAILED
      );
    }

    return parsed.data;
  }
}