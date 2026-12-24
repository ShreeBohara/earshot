/**
 * What a failed migration may say. A deploy's log is public, and Postgres quotes people's rows: in
 * `detail` and `where`, and in the message when a value doesn't convert (class 22) or a function
 * raised the error (class P0). The rest names tables, columns and rules.
 */
export function migrationFailure(error: unknown): string {
  const { query, cause = error } = error as { query?: string; cause?: unknown };
  // A connection that can't be opened fails with an event: a page of internals, and no reason.
  if (cause instanceof Event) {
    return "Couldn't connect to the database. Is DATABASE_URL_DIRECT's address right?";
  }
  const { code, message, table, column, constraint } = cause as Partial<
    Record<"code" | "message" | "table" | "column" | "constraint", string>
  >;
  const quotesRows = /^(22|P0)/.test(code ?? "");
  return [
    quotesRows ? "The reason isn't shown: it can quote people's data." : message,
    code && `Postgres error ${code}`,
    table && `table ${table}`,
    column && `column ${column}`,
    constraint && `constraint ${constraint}`,
    query && `while running:\n${query}`,
  ]
    .filter(Boolean)
    .join("\n");
}
