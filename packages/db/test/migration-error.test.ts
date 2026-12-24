import { sql } from "drizzle-orm";
import { beforeAll, expect, it } from "vitest";
import { migrationFailure } from "../src/migration-error";
import { migratedDb } from "./db";

const PRIVATE = "Acme wants out by March";
let db: Awaited<ReturnType<typeof migratedDb>>["db"];

beforeAll(async () => {
  ({ db } = await migratedDb());
  await db.execute(sql`create table calls (id int primary key, said text, twice text)`);
  await db.execute(
    sql`insert into calls values (1, ${PRIVATE}, ${PRIVATE}), (2, null, ${PRIVATE})`,
  );
});

/** What the error holds, and what the log may show of it, for a migration that fails on real rows. */
async function failing(statement: string) {
  const error = await db.execute(sql.raw(statement)).then(
    () => expect.fail("it worked"),
    (reason: Error) => reason,
  );
  const { message, detail, where } = error.cause as Record<string, string | undefined>;
  return { held: [message, detail, where].join("\n"), shown: migrationFailure(error) };
}

it.each([
  ["create unique index calls_twice_idx on calls (twice)", ["23505", "calls_twice_idx"]],
  ["alter table calls add constraint said_short check (length(said) < 5)", ["23514", "said_short"]],
  ["alter table calls alter column said type int using said::int", ["22P02"]],
  [
    "do $$ declare r record; begin for r in select * from calls loop raise exception 'bad row: %', r.said; end loop; end $$",
    ["P0001"],
  ],
])("says why a migration failed without quoting a row: %s", async (statement, reasons) => {
  const { shown } = await failing(statement);
  for (const reason of [...reasons, statement]) expect(shown).toContain(reason);
  expect(shown).not.toContain(PRIVATE);
});

it("says it in Postgres's own words when they only name things", async () => {
  const { shown } = await failing("alter table calls alter column said set not null");
  expect(shown).toContain('column "said" of relation "calls" contains null values');
  expect(shown).toContain("Postgres error 23502\ntable calls\ncolumn said");
});

it("needs the filter: Postgres does quote rows", async () => {
  const { held } = await failing("create unique index calls_twice_idx on calls (twice)");
  expect(held).toContain(PRIVATE);
  expect(
    (await failing("alter table calls alter column said type int using said::int")).held,
  ).toContain(PRIVATE);
});

it("says so when the database can't be reached", () => {
  const error = Object.assign(new Error("Failed query: select 1"), { cause: new Event("error") });
  expect(migrationFailure(error)).toMatch(/^Couldn't connect to the database/);
});
