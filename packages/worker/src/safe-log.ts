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
