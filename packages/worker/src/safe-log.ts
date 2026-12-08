/**
 * Privacy-preserving logging. Every log line is built only from these fixed
 * route labels, an integer HTTP status, and fixed error categories, so no URL,
 * query, IP address, user agent, or location can ever reach the logs, even by
 * accident. Values outside the allowed sets are dropped.
 */
const routes = ["health", "snapshot", "pack", "other", "scheduled"] as const;
const errors = ["storage", "poll"] as const;

export interface SafeLogFields {
  readonly route: typeof routes[number];
  readonly status?: number;
  readonly error?: typeof errors[number];
}

export function safeLog(fields: SafeLogFields, write: (line: string) => void = console.log): void {
  if (!routes.includes(fields.route)) return;
  const entry: Record<string, string | number> = { route: fields.route };
  if (typeof fields.status === "number" && Number.isInteger(fields.status)
    && fields.status >= 100 && fields.status <= 599) entry.status = fields.status;
  if (fields.error !== undefined && errors.includes(fields.error)) entry.error = fields.error;
  write(JSON.stringify(entry));
}
