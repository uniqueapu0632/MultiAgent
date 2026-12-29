/**
 * Model Context Protocol (MCP) server configurations
 *
 * 1. GitHub - PR/repo operations
 * 2. ESLint - linting and style analysis
 */

export const mcpServersConfig = {
  /**
   * GitHub MCP Server. The server expects GITHUB_PERSONAL_ACCESS_TOKEN,
   * so we map our GITHUB_TOKEN from .env onto that name.
   * The token is optional (needed for private repos / higher rate limits).
   */
  github: {
    type: 'stdio' as const,
    command: 'npx',
    args: ['-y', '@modelcontextprotocol/server-github'],
    env: {
      GITHUB_PERSONAL_ACCESS_TOKEN: process.env.GITHUB_TOKEN || ''
    }
  },

  /** ESLint MCP Server. No authentication required. */
  eslint: {
    type: 'stdio' as const,
    command: 'npx',
    args: ['-y', '@eslint/mcp@latest'],
    env: {}
  }
};
