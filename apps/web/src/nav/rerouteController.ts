/*
 * Copyright 2026 RidgetopWalker LLC
 * Licensed under the Apache License, Version 2.0.
 */

/**
 * Cooldown + in-flight deduplication controller for automatic off-route rerouting.
 *
 * Invariants:
 * - Never runs two reroutes concurrently.
 * - Enforces a minimum cooldown (default 5 s) between automatic reroute attempts so
 *   GPS jitter or off-graph areas never thrash the local router.
 * - Manual "Reroute" taps bypass the cooldown while still respecting the in-flight guard.
 * - Resetting (on navigation stop or destination change) invalidates any in-flight work.
 */

export const DEFAULT_REROUTE_COOLDOWN_MS = 5_000;

export type RerouteStatus = "idle" | "rerouting" | "failed";

export interface RerouteControllerOptions {
  cooldownMs?: number;
  now?: () => number;
}

export class RerouteController {
  private readonly cooldownMs: number;
  private readonly now: () => number;
  private inFlight = false;
  private lastAttemptAt = Number.NEGATIVE_INFINITY;
  private generation = 0;
  private status: RerouteStatus = "idle";

  constructor(options: RerouteControllerOptions = {}) {
    this.cooldownMs = options.cooldownMs ?? DEFAULT_REROUTE_COOLDOWN_MS;
    this.now = options.now ?? (() => Date.now());
  }

  getState(): { status: RerouteStatus; inFlight: boolean } {
    return { status: this.status, inFlight: this.inFlight };
  }

  /**
   * Returns a generation token if a reroute may begin now, or null if skipped due to
   * an in-flight reroute or cooldown window.
   */
  tryBegin(manual = false): number | null {
    if (this.inFlight) return null;
    const t = this.now();
    if (!manual && t - this.lastAttemptAt < this.cooldownMs) return null;
    this.inFlight = true;
    this.lastAttemptAt = t;
    this.status = "rerouting";
    return this.generation;
  }

  /** Records the outcome of a started reroute. Returns false if the token is stale (reset occurred). */
  finish(token: number, succeeded: boolean): boolean {
    if (token !== this.generation) return false;
    this.inFlight = false;
    this.status = succeeded ? "idle" : "failed";
    return true;
  }

  /** Clears failed state once the user is back on route without waiting for another attempt. */
  markOnRoute(): void {
    if (!this.inFlight) this.status = "idle";
  }

  /** Cancels any pending work and resets cooldown/status for a new trip or destination. */
  reset(): void {
    this.generation += 1;
    this.inFlight = false;
    this.lastAttemptAt = Number.NEGATIVE_INFINITY;
    this.status = "idle";
  }
}
