/**
 * Rate Limiter for API requests and token usage.
 *
 * Uses a 60-second sliding window to enforce:
 * - Maximum requests per minute
 * - Maximum estimated tokens per minute
 * - Maximum concurrent requests
 *
 * Capacity is checked and reserved synchronously to prevent
 * concurrent callers from exceeding configured limits.
 */

export interface RateLimiterConfig {
  /** Maximum requests per minute */
  maxRequestsPerMinute: number;

  /** Maximum tokens per minute */
  maxTokensPerMinute: number;

  /** Maximum concurrent requests */
  maxConcurrent: number;
}

export const DEFAULT_RATE_LIMITS: RateLimiterConfig = {
  maxRequestsPerMinute: 50,
  maxTokensPerMinute: 100000,
  maxConcurrent: 5
};

interface RequestRecord {
  id: number;
  timestamp: number;
  tokens: number;
}

export interface RateLimitStatus {
  activeRequests: number;
  requestsInWindow: number;
  tokensInWindow: number;
  availableRequests: number;
  availableTokens: number;
}

const WINDOW_MS = 60000;
const MIN_WAIT_MS = 100;
const MAX_WAIT_MS = 5000;

/**
 * Sliding-window rate limiter.
 */
export class RateLimiter {
  private config: RateLimiterConfig;

  private requestHistory: RequestRecord[] = [];

  private activeRequests = 0;

  private waitQueue: Array<() => void> = [];

  private nextRequestId = 0;

  /**
   * Tracks active reservations so completed requests
   * update the correct token record.
   */
  private activeReservationIds: number[] = [];

  constructor(config: Partial<RateLimiterConfig> = {}) {
    this.config = {
      ...DEFAULT_RATE_LIMITS,
      ...config
    };

    for (const [name, value] of Object.entries(this.config)) {
      if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(
          `${name} must be a positive safe integer`
        );
      }
    }
  }

  /**
   * Wait until a request can be made within rate limits.
   *
   * IMPORTANT:
   * Checking capacity and reserving it must happen
   * synchronously, without an await between them.
   *
   * @param estimatedTokens Estimated tokens for this request
   */
  async acquire(
    estimatedTokens: number = 1000
  ): Promise<void> {
    await this.acquireReservation(estimatedTokens);
  }

  /**
   * Acquire capacity and return a unique reservation ID.
   *
   * This is useful for correctly associating actual token
   * usage with a particular concurrent request.
   */
  async acquireReservation(
    estimatedTokens: number = 1000
  ): Promise<number> {
    this.validateTokens(estimatedTokens);

    while (true) {
      this.pruneOldRecords();

      /**
       * Atomic check-and-claim section.
       *
       * JavaScript executes this synchronous block without
       * interleaving another Promise continuation.
       */
      if (this.canProceed(estimatedTokens)) {
        const reservationId = ++this.nextRequestId;

        this.activeRequests++;

        this.activeReservationIds.push(reservationId);

        this.requestHistory.push({
          id: reservationId,
          timestamp: Date.now(),
          tokens: estimatedTokens
        });

        return reservationId;
      }

      /**
       * If concurrency is exhausted, wait for a slot.
       * Otherwise wait for sliding-window capacity.
       */
      if (this.activeRequests >= this.config.maxConcurrent) {
        await this.waitForSlot();
      } else {
        await this.waitForRateLimit(estimatedTokens);
      }
    }
  }

  /**
   * Release a request slot.
   *
   * For backward compatibility, release() without a
   * reservation ID releases the oldest active reservation.
   *
   * For concurrent requests, prefer releaseReservation().
   *
   * @param actualTokens Actual tokens consumed
   */
  release(actualTokens?: number): void {
    const reservationId = this.activeReservationIds[0];

    if (reservationId === undefined) {
      return;
    }

    this.releaseReservation(reservationId, actualTokens);
  }

  /**
   * Release a specific reservation.
   *
   * This ensures actual token usage is applied to
   * the correct request, even if requests finish
   * in a different order.
   */
  releaseReservation(
    reservationId: number,
    actualTokens?: number
  ): void {
    const activeIndex =
      this.activeReservationIds.indexOf(reservationId);

    if (activeIndex === -1) {
      return;
    }

    if (actualTokens !== undefined) {
      if (
        !Number.isFinite(actualTokens) ||
        actualTokens < 0
      ) {
        throw new Error(
          "Actual tokens must be a non-negative finite number"
        );
      }
    }

    this.activeReservationIds.splice(activeIndex, 1);

    this.activeRequests = Math.max(
      0,
      this.activeRequests - 1
    );

    /**
     * Update the matching request record.
     */
    if (actualTokens !== undefined) {
      const record = this.requestHistory.find(
        (request) => request.id === reservationId
      );

      if (record) {
        record.tokens = actualTokens;
      }
    }

    /**
     * Wake the next waiting request.
     */
    const next = this.waitQueue.shift();

    if (next) {
      next();
    }
  }

  /**
   * Return current rate-limit status.
   */
  getStatus(): RateLimitStatus {
    this.pruneOldRecords();

    const requestsInWindow = this.requestHistory.length;

    const tokensInWindow = this.requestHistory.reduce(
      (sum, request) => sum + request.tokens,
      0
    );

    return {
      activeRequests: this.activeRequests,

      requestsInWindow,

      tokensInWindow,

      availableRequests: Math.max(
        0,
        this.config.maxRequestsPerMinute - requestsInWindow
      ),

      availableTokens: Math.max(
        0,
        this.config.maxTokensPerMinute - tokensInWindow
      )
    };
  }

  /**
   * Check whether a request can proceed immediately.
   *
   * This method does not reserve capacity.
   * Only acquireReservation() claims a slot.
   */
  canProceed(
    estimatedTokens: number = 1000
  ): boolean {
    this.pruneOldRecords();

    if (
      !Number.isFinite(estimatedTokens) ||
      estimatedTokens < 0 ||
      estimatedTokens > this.config.maxTokensPerMinute
    ) {
      return false;
    }

    const requestsInWindow = this.requestHistory.length;

    const tokensInWindow = this.requestHistory.reduce(
      (sum, request) => sum + request.tokens,
      0
    );

    return (
      this.activeRequests < this.config.maxConcurrent &&
      requestsInWindow < this.config.maxRequestsPerMinute &&
      tokensInWindow + estimatedTokens <=
        this.config.maxTokensPerMinute
    );
  }

  /**
   * Validate estimated token usage.
   *
   * A request exceeding the configured token limit
   * must be rejected immediately rather than waiting.
   */
  private validateTokens(estimatedTokens: number): void {
    if (
      !Number.isSafeInteger(estimatedTokens) ||
      estimatedTokens < 0
    ) {
      throw new Error(
        "Estimated tokens must be a non-negative safe integer"
      );
    }

    if (estimatedTokens > this.config.maxTokensPerMinute) {
      throw new Error(
        `Request requires ${estimatedTokens} tokens, ` +
        `but the maximum is ${this.config.maxTokensPerMinute}`
      );
    }
  }

  /**
   * Wait until a concurrent request slot is available.
   */
  private async waitForSlot(): Promise<void> {
    while (this.activeRequests >= this.config.maxConcurrent) {
      await new Promise<void>((resolve) => {
        this.waitQueue.push(resolve);
      });
    }
  }

  /**
   * Wait until request-per-minute and token-per-minute
   * limits permit another request.
   *
   * Concurrency is handled separately.
   */
  private async waitForRateLimit(
    estimatedTokens: number
  ): Promise<void> {
    while (true) {
      this.pruneOldRecords();

      const requestsInWindow = this.requestHistory.length;

      const tokensInWindow = this.requestHistory.reduce(
        (sum, request) => sum + request.tokens,
        0
      );

      const requestLimitAvailable =
        requestsInWindow < this.config.maxRequestsPerMinute;

      const tokenLimitAvailable =
        tokensInWindow + estimatedTokens <=
        this.config.maxTokensPerMinute;

      if (requestLimitAvailable && tokenLimitAvailable) {
        return;
      }

      const oldest = this.requestHistory[0];

      if (!oldest) {
        throw new Error(
          "Unable to satisfy rate limit"
        );
      }

      const expiresAt = oldest.timestamp + WINDOW_MS;

      const waitTime = Math.min(
        Math.max(
          MIN_WAIT_MS,
          expiresAt - Date.now() + MIN_WAIT_MS
        ),
        MAX_WAIT_MS
      );

      await new Promise<void>((resolve) => {
        setTimeout(resolve, waitTime);
      });
    }
  }

  /**
   * Remove records older than the sliding window.
   *
   * Active reservations remain tracked separately,
   * even after their history records expire.
   */
  private pruneOldRecords(): void {
    const cutoff = Date.now() - WINDOW_MS;

    this.requestHistory = this.requestHistory.filter(
      (request) => request.timestamp > cutoff
    );
  }
}

/**
 * Wrap an asynchronous operation with rate limiting.
 *
 * Capacity is acquired before execution and released
 * in a finally block, even if the operation fails.
 *
 * Each operation releases its own reservation.
 */
export async function withRateLimit<T>(
  rateLimiter: RateLimiter,
  fn: () => Promise<T>,
  estimatedTokens: number = 1000
): Promise<T> {
  const reservationId =
    await rateLimiter.acquireReservation(estimatedTokens);

  try {
    return await fn();
  } finally {
    rateLimiter.releaseReservation(reservationId);
  }
}

/**
 * Global rate limiter instance.
 */
export const globalRateLimiter = new RateLimiter();