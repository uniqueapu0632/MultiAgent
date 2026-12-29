import * as dotenv from 'dotenv';
import * as fs from 'fs';
import * as path from 'path';
import { CodeReviewOrchestrator } from './orchestrator.js';
import { ReportGenerator, formatError } from './utils/index.js';

// Load environment variables
dotenv.config();

const USAGE = 'Usage: npm run dev -- <owner> <repo> <pr-number>\nExample: npm run dev -- octocat Hello-World 1';

function fail(message: string): never {
  console.error(`\n❌ ${message}\n`);
  process.exit(1);
}

/**
 * Main entry point for the Claude Multi-Agent Code Review System
 * Usage: npm run dev <owner> <repo> <pr-number>
 */
async function main(): Promise<void> {
  const [owner, repo, prStr] = process.argv.slice(2);

  // Validate command line arguments
  if (!owner || !repo || !prStr) {
    fail(`Missing arguments.\n${USAGE}`);
  }
  if (!/^\d+$/.test(prStr) || Number(prStr) < 1) {
    fail(`PR number must be a positive integer, got "${prStr}".\n${USAGE}`);
  }
  const prNumber = parseInt(prStr, 10);

  // Validate authentication: Anthropic API key OR AWS Bedrock credentials
  const hasAnthropic = Boolean(process.env.ANTHROPIC_API_KEY);
  const hasAws = Boolean(process.env.AWS_ACCESS_KEY_ID && process.env.AWS_SECRET_ACCESS_KEY);

  if (hasAnthropic) {
    console.log('🔐 Using Anthropic API authentication');
  } else if (hasAws) {
    if (!process.env.AWS_REGION) {
      fail('AWS credentials found but AWS_REGION is not set.\nSet it, for example: AWS_REGION=us-east-1');
    }
    console.log('🔐 Using AWS Bedrock authentication');
  } else {
    fail(
      'No authentication configured. Choose one:\n' +
        '  1. Anthropic API: set ANTHROPIC_API_KEY\n' +
        '  2. AWS Bedrock:   set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and AWS_REGION'
    );
  }

  // Validate ANTHROPIC_MODEL
  if (!process.env.ANTHROPIC_MODEL) {
    fail(
      'ANTHROPIC_MODEL is not set. Add it to your .env file:\n' +
        '  Anthropic API: ANTHROPIC_MODEL=claude-sonnet-4-5-20250929\n' +
        '  AWS Bedrock:   ANTHROPIC_MODEL=us.anthropic.claude-sonnet-4-5-20250929-v1:0'
    );
  }

  console.log(`🔍 Reviewing ${owner}/${repo}#${prNumber} ...`);

  try {
    const orchestrator = new CodeReviewOrchestrator();
    const report = await orchestrator.reviewPullRequest(owner, repo, prNumber);

    const generator = new ReportGenerator();
    const reportsDir = path.resolve('reports');
    fs.mkdirSync(reportsDir, { recursive: true });

    const base = path.join(reportsDir, `${owner}_${repo}_${prNumber}`);
    const outputs: Array<[string, string]> = [
      [`${base}.md`, generator.generateMarkdownReport(report)],
      [`${base}.html`, generator.generateHTMLReport(report)],
      [`${base}.json`, generator.generateJSONReport(report)]
    ];

    for (const [file, content] of outputs) {
      fs.writeFileSync(file, content, 'utf8');
      console.log(`✅ Saved ${path.relative(process.cwd(), file)}`);
    }

    console.log(
      `\n📊 Files: ${report.summary.totalFiles} | Score: ${report.summary.overallScore}/100 | ` +
        `Critical/high issues: ${report.summary.criticalIssues} | ` +
        `Refactorings: ${report.summary.refactoringOpportunities}`
    );
  } catch (error) {
    console.error(`\n❌ Review failed: ${formatError(error)}`);
    console.error('   Check your credentials, the PR number, and your network, then try again.');
    process.exit(1);
  }
}

main();