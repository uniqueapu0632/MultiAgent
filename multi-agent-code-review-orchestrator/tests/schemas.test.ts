import { describe, it, expect } from 'vitest';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  CodeQualityResultSchema,
  TestCoverageResultSchema,
  RefactoringSuggestionSchema
} from '../src/types/analysis-results';
import { ReviewReportSchema, ReviewReportJSONSchema } from '../src/types/report-types';
import { RateLimiter } from '../src/utils/rate-limiter';
import { withRetry, withTimeout, ReviewError, ErrorCodes } from '../src/utils/error-handler';

const codeQuality = {
  file: 'src/a.ts',
  issues: [
    {
      line: 10,
      severity: 'high',
      category: 'security',
      description: 'Unsanitised input',
      suggestion: 'Validate it'
    }
  ],
  overallScore: 70,
  summary: 'ok'
};

const testCoverage = {
  file: 'src/a.ts',
  hasTests: false,
  testFiles: [],
  untestedPaths: [
    {
      type: 'function',
      location: 'foo()',
      priority: 'high',
      reasoning: 'no tests',
      suggestedTest: "foo('') returns []"
    }
  ],
  coverageEstimate: 0,
  summary: 'none'
};

const refactoring = {
  file: 'src/a.ts',
  suggestions: [
    {
      type: 'modernize',
      location: 'line 3',
      impact: 'low',
      description: 'use const',
      before: 'var a = 1',
      after: 'const a = 1',
      benefits: 'safer'
    }
  ],
  summary: 'ok'
};

const report = {
  pullRequest: { owner: 'o', repo: 'r', number: 1 },
  fileReviews: [{ file: 'src/a.ts', codeQuality, testCoverage, refactorings: refactoring }],
  summary: {
    totalFiles: 1,
    overallScore: 70,
    criticalIssues: 1,
    highPriorityTests: 1,
    refactoringOpportunities: 1
  },
  recommendations: [{ priority: 'high', category: 'security', description: 'fix', files: ['src/a.ts'] }],
  metadata: { analyzedAt: '2026-01-01T00:00:00Z', duration: 1, agentVersions: { a: '1.0.0' } }
};

describe('Zod schemas: valid data', () => {
  it('accepts valid CodeQualityResult', () => {
    expect(() => CodeQualityResultSchema.parse(codeQuality)).not.toThrow();
  });
  it('accepts valid TestCoverageResult', () => {
    expect(() => TestCoverageResultSchema.parse(testCoverage)).not.toThrow();
  });
  it('accepts valid RefactoringSuggestion', () => {
    expect(() => RefactoringSuggestionSchema.parse(refactoring)).not.toThrow();
  });
  it('accepts valid ReviewReport', () => {
    expect(() => ReviewReportSchema.parse(report)).not.toThrow();
  });
});

describe('Zod schemas: invalid data', () => {
  it('rejects a bad severity', () => {
    const bad = { ...codeQuality, issues: [{ ...codeQuality.issues[0], severity: 'urgent' }] };
    expect(() => CodeQualityResultSchema.parse(bad)).toThrow();
  });
  it('rejects a missing field', () => {
    const { summary: _omit, ...bad } = codeQuality;
    expect(() => CodeQualityResultSchema.parse(bad)).toThrow();
  });
  it('rejects wrong types', () => {
    expect(() => TestCoverageResultSchema.parse({ ...testCoverage, hasTests: 'no' })).toThrow();
  });
  it('rejects a score above 100', () => {
    expect(() => CodeQualityResultSchema.parse({ ...codeQuality, overallScore: 101 })).toThrow();
  });
});

describe('Zod schemas: edge cases', () => {
  it('accepts empty arrays', () => {
    expect(() => CodeQualityResultSchema.parse({ ...codeQuality, issues: [] })).not.toThrow();
    expect(() => ReviewReportSchema.parse({ ...report, fileReviews: [], recommendations: [] })).not.toThrow();
  });
  it('accepts boundary scores 0 and 100', () => {
    expect(() => CodeQualityResultSchema.parse({ ...codeQuality, overallScore: 0 })).not.toThrow();
    expect(() => CodeQualityResultSchema.parse({ ...codeQuality, overallScore: 100 })).not.toThrow();
  });
  it('rejects a score below 0', () => {
    expect(() => TestCoverageResultSchema.parse({ ...testCoverage, coverageEstimate: -1 })).toThrow();
  });
});

describe('JSON schema export', () => {
  it('produces an object schema with required properties', () => {
    const js = zodToJsonSchema(CodeQualityResultSchema, { $refStrategy: 'root' }) as any;
    expect(js.type).toBe('object');
    expect(js.required).toEqual(expect.arrayContaining(['file', 'issues', 'overallScore', 'summary']));
  });
  it('exports the ReviewReport JSON schema', () => {
    const js = ReviewReportJSONSchema as any;
    expect(js.type).toBe('object');
    expect(js.required).toEqual(expect.arrayContaining(['pullRequest', 'fileReviews', 'summary']));
  });
});

describe('Utilities', () => {
  it('withRetry retries then succeeds', async () => {
    let calls = 0;
    const result = await withRetry(async () => {
      calls++;
      if (calls < 2) throw new Error('flaky');
      return 'ok';
    }, 3, 1);
    expect(result).toBe('ok');
    expect(calls).toBe(2);
  });
  it('withRetry throws RETRY_EXHAUSTED', async () => {
    await expect(withRetry(async () => { throw new Error('x'); }, 2, 1)).rejects.toMatchObject({
      code: ErrorCodes.RETRY_EXHAUSTED
    });
  });
  it('withTimeout throws AGENT_TIMEOUT', async () => {
    const slow = () => new Promise<string>((r) => setTimeout(() => r('late'), 200));
    const err = await withTimeout(slow, 20).catch((e) => e);
    expect(err).toBeInstanceOf(ReviewError);
    expect(err.code).toBe(ErrorCodes.AGENT_TIMEOUT);
  });
  it('withTimeout returns the value when fast', async () => {
    expect(await withTimeout(async () => 'fast', 100)).toBe('fast');
  });
  it('RateLimiter blocks beyond the concurrent limit', () => {
    const rl = new RateLimiter({ maxConcurrent: 1 });
    expect(rl.canProceed()).toBe(true);
    void rl.acquire();
    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(rl.canProceed()).toBe(false);
        rl.release();
        expect(rl.canProceed()).toBe(true);
        resolve();
      }, 10);
    });
  });
  it('RateLimiter enforces requests per minute', async () => {
    const rl = new RateLimiter({ maxRequestsPerMinute: 2, maxConcurrent: 10 });
    await rl.acquire(); rl.release();
    await rl.acquire(); rl.release();
    expect(rl.canProceed()).toBe(false);
    expect(rl.getStatus().requestsInWindow).toBe(2);
  });
});