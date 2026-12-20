/**
 * Properties of `ownedBy` (app/db/owned.server.ts), against the local D1 database. The example tests in
 * data-isolation.test.ts stay: they cover the routes and one row per table; these cover any mix of users, rows
 * and calls.
 *
 * For any set of users, any rows in every table of USER_OWNED_TABLES, and any sequence of calls through `ownedBy`:
 *
 * 1. Reads: every select returns exactly the caller's rows, whatever condition is added: one that names another
 *    user's row, or raw SQL with an OR in it (`CONDITIONS`).
 * 2. Writes: an update or delete changes only the caller's rows. Every other user's rows, in every table, read
 *    the same before and after. A `userId` in the values never moves a row to another user, and an insert is
 *    always the caller's.
 *
 * The rows are generated from each table's columns, so a table added to USER_OWNED_TABLES is covered without a
 * change here, and this file is the same in every app built from the template. `tableInfo` says what it can
 * generate; a table it can't (a foreign key to a table that isn't user-owned, say) fails with a message.
 *
 * How to replay a failure from its seed: docs/property-tests.md.
 */
import { eq, getTableColumns, getTableName, or, sql, type SQL } from "drizzle-orm";
import { getTableConfig, type SQLiteColumn } from "drizzle-orm/sqlite-core";
import fc from "fast-check";
import { beforeAll, describe, expect, it } from "vitest";

import { ownedBy, USER_OWNED_TABLES, type OwnedTable } from "~/db/owned.server";
import { user } from "~/db/schema";

import { createAppContext, createSignedInUser } from "./helpers";
import { PROPERTY_TIMEOUT_MS, propertyRun } from "./property";

type Row = Record<string, unknown>;

interface TableInfo {
  name: string;
  table: OwnedTable;
  columns: Record<string, SQLiteColumn>;
  /** Columns that point at another user-owned table: a row's parent is always one of its own user's rows. */
  parents: { key: string; parent: string; nullable: boolean }[];
  /** Columns with generated values: all but `id`, `userId` and the parents. */
  valueKeys: string[];
  /** Columns an update may set: the value columns that aren't unique. */
  changeKeys: string[];
  /** `user_id` is unique: at most one row per user. */
  onePerUser: boolean;
}

function tableInfo(name: string, table: OwnedTable): TableInfo {
  const columns = getTableColumns(table) as Record<string, SQLiteColumn>;
  const keyOf = (column: SQLiteColumn) => {
    const key = Object.keys(columns).find((candidate) => columns[candidate] === column);
    if (!key) throw new Error(`${name}: no property for column ${column.name}`);
    return key;
  };
  const config = getTableConfig(table);
  if (!("id" in columns)) throw new Error(`${name} needs an id primary key`);
  if (config.uniqueConstraints.length > 0 || config.indexes.some((index) => index.config.unique)) {
    throw new Error(`${name} has a unique constraint over several columns: teach this test to generate rows for it`);
  }

  const parents: TableInfo["parents"] = [];
  for (const foreignKey of config.foreignKeys) {
    const { columns: from, foreignTable } = foreignKey.reference();
    if (foreignTable === user) continue;
    const parent = Object.entries(USER_OWNED_TABLES).find(([, owned]) => owned === foreignTable)?.[0];
    if (!parent || from.length !== 1) {
      throw new Error(`${name} references ${getTableName(foreignTable)}, which this test can't make rows for`);
    }
    parents.push({ key: keyOf(from[0]!), parent, nullable: !from[0]!.notNull });
  }

  const fixed = new Set(["id", "userId", ...parents.map(({ key }) => key)]);
  const valueKeys = Object.keys(columns).filter((key) => !fixed.has(key));
  return {
    name,
    table,
    columns,
    parents,
    valueKeys,
    changeKeys: valueKeys.filter((key) => !columns[key]!.isUnique),
    onePerUser: columns.userId!.isUnique,
  };
}

/** Parents before children, so rows can be inserted in this order and deleted in the reverse. */
function parentsFirst(infos: TableInfo[]): TableInfo[] {
  const sorted: TableInfo[] = [];
  const visit = (info: TableInfo, path: string[]) => {
    if (sorted.includes(info)) return;
    if (path.includes(info.name)) throw new Error(`tables reference each other in a circle: ${path.join(" > ")}`);
    for (const { parent } of info.parents) {
      visit(
        infos.find((candidate) => candidate.name === parent)!,
        [...path, info.name],
      );
    }
    sorted.push(info);
  };
  for (const info of infos) visit(info, []);
  return sorted;
}

const TABLES = parentsFirst(
  Object.entries(USER_OWNED_TABLES).map(([name, table]) => tableInfo(name, table as OwnedTable)),
);

let uniqueCount = 0;

/** Any value the column can hold. Unique columns get a value no other row has. */
function valueOf(column: SQLiteColumn): fc.Arbitrary<unknown> {
  let value: fc.Arbitrary<unknown>;
  if (column.enumValues?.length) value = fc.constantFrom(...column.enumValues);
  else if (column.dataType === "string") value = fc.string({ maxLength: 20 });
  else if (column.dataType === "number") value = fc.integer({ min: -1_000_000, max: 1_000_000 });
  else if (column.dataType === "boolean") value = fc.boolean();
  else if (column.dataType === "date") {
    // Whole seconds: a "timestamp" column stores no milliseconds.
    value = fc.integer({ min: 946_684_800, max: 4_102_444_800 }).map((seconds) => new Date(seconds * 1000));
  } else throw new Error(`column ${column.name}: no generator for ${column.dataType} (${column.columnType})`);

  if (column.isUnique) {
    if (column.dataType !== "string") throw new Error(`column ${column.name}: only text columns can be unique here`);
    return value.map((text) => `${String(text)}#${++uniqueCount}`);
  }
  return column.notNull ? value : fc.option(value, { nil: null });
}

const valuesOf = (info: TableInfo, keys: string[]) =>
  fc.record(Object.fromEntries(keys.map((key) => [key, valueOf(info.columns[key]!)])));

interface PlannedRow {
  values: Row;
  /** For each parent column, which of the user's rows in the parent table (modulo how many), or null for none. */
  parents: Record<string, number | null>;
}

function plannedRow(info: TableInfo): fc.Arbitrary<PlannedRow> {
  return fc.record({
    values: valuesOf(info, info.valueKeys),
    parents: fc.record(
      Object.fromEntries(
        info.parents.map(({ key, nullable }) => [key, nullable ? fc.option(fc.nat(9), { nil: null }) : fc.nat(9)]),
      ),
    ),
  });
}

const USERS = 3;

/**
 * The conditions a call adds to the scope:
 * - none: every row of the caller's.
 * - id: `id = <a row>`.
 * - or: `id = <a row> or id = <another row>`, built with Drizzle's `or`.
 * - raw_or: the same as raw SQL, with no parentheses of its own. Joined to the scope carelessly it reads as
 *   `(user_id = <caller> and id = <a row>) or id = <another row>`, and the second row is anyone's.
 */
const CONDITIONS = ["none", "id", "or", "raw_or"] as const;
type Condition = (typeof CONDITIONS)[number];

interface Call {
  table: string;
  /** Which user makes the call. */
  caller: number;
  /**
   * - update, delete: on every row the condition matches.
   * - steal: an update that also names another user as the owner.
   * - plant: an insert that names another user as the owner.
   */
  kind: "update" | "delete" | "steal" | "plant";
  /** The condition's shape, and the rows it names: picked from every user's rows in the table (modulo how many). */
  condition: Condition;
  targets: [number, number];
  /** The other user, for steal and plant (an offset from the caller, never the caller). */
  other: number;
  change: Row;
  row: PlannedRow;
}

const call: fc.Arbitrary<Call> = fc.oneof(
  ...TABLES.map((info) =>
    fc.record({
      table: fc.constant(info.name),
      caller: fc.nat(USERS - 1),
      kind: fc.constantFrom("update", "delete", "steal", "plant"),
      condition: fc.constantFrom(...CONDITIONS),
      targets: fc.tuple(fc.nat(19), fc.nat(19)),
      other: fc.integer({ min: 1, max: USERS - 1 }),
      change: fc.subarray(info.changeKeys, { minLength: 1 }).chain((keys) => valuesOf(info, keys)),
      row: plannedRow(info),
    }),
  ),
);

const scenario = fc.record({
  /** For each user, their rows in each table. */
  rows: fc.array(
    fc.record(
      Object.fromEntries(
        TABLES.map((info) => [info.name, fc.array(plannedRow(info), { maxLength: info.onePerUser ? 1 : 3 })]),
      ),
    ),
    { minLength: USERS, maxLength: USERS },
  ),
  calls: fc.array(call, { minLength: 1, maxLength: 5 }),
});

const db = () => createAppContext().app.db;
const idColumn = (info: TableInfo) => info.columns.id!;
const byId = (info: TableInfo, id: string): SQL => eq(idColumn(info), id);

/** The condition of this shape naming these rows, and whether a row matches it. */
function conditionOn(info: TableInfo, condition: Condition, rows: Row[]) {
  const ids = rows.slice(0, condition === "id" ? 1 : 2).map((row) => String(row.id));
  if (condition === "none" || ids.length === 0) return { where: undefined, matches: () => true };
  const [first, second = first] = ids as [string, string?];
  const where = {
    id: byId(info, first),
    or: or(byId(info, first), byId(info, second)) as SQL,
    raw_or: sql`${idColumn(info)} = ${first} or ${idColumn(info)} = ${second}`,
  }[condition];
  return { where, matches: (row: Row) => ids.includes(String(row.id)) };
}
const sortById = (rows: Row[]) => [...rows].sort((a, b) => String(a.id).localeCompare(String(b.id)));

let userIds: string[];
beforeAll(async () => {
  userIds = [];
  for (let index = 0; index < USERS; index += 1) {
    userIds.push((await createSignedInUser(`owner-scoping-${index}@example.test`)).id);
  }
});

/** Every row of every user-owned table, read with `db` directly: the truth the scoped reads are checked against. */
async function snapshot(): Promise<Record<string, Row[]>> {
  const all: Record<string, Row[]> = {};
  for (const info of TABLES) all[info.name] = sortById(await db().select().from(info.table));
  return all;
}

async function clearTables() {
  for (const info of [...TABLES].reverse()) await db().delete(info.table);
}

let rowCount = 0;

/**
 * The row to insert for a user, or null when it needs a parent the user has none of. `existing` is the user's
 * rows so far, by table.
 */
function buildRow(info: TableInfo, planned: PlannedRow, existing: Record<string, Row[]>): Row | null {
  const row: Row = { id: `${info.name}_${++rowCount}`, ...planned.values };
  for (const { key, parent, nullable } of info.parents) {
    const choice = planned.parents[key];
    const candidates = existing[parent] ?? [];
    if (choice === null || choice === undefined || candidates.length === 0) {
      if (!nullable) return null;
      row[key] = null;
    } else row[key] = candidates[choice % candidates.length]!.id;
  }
  return row;
}

const ownRows = (all: Record<string, Row[]>, userId: string) =>
  Object.fromEntries(Object.entries(all).map(([name, rows]) => [name, rows.filter((row) => row.userId === userId)]));

/**
 * Each user's scoped reads of every table return exactly their own rows. `thorough` (once per case, before the
 * calls) also checks the scope as a bare condition and, for every row, a read by every user that names that row.
 */
async function expectScopedReads(all: Record<string, Row[]>, thorough: boolean) {
  for (const userId of userIds) {
    const mine = ownedBy(db(), userId);
    for (const info of TABLES) {
      const expected = all[info.name]!.filter((row) => row.userId === userId);
      expect(sortById(await mine.select(info.table, info.columns)), `${info.name} select`).toEqual(expected);
      if (!thorough) continue;
      // The scope as a bare condition, for joins and aggregates.
      const scoped = await db().select().from(info.table).where(mine.where(info.table));
      expect(sortById(scoped), `${info.name} where`).toEqual(expected);
      // A condition naming one row: found when it is the caller's, never when it is someone else's.
      // `or` is left to the calls: it builds the same SQL here as `id`.
      for (const row of all[info.name]!) {
        for (const condition of ["id", "raw_or"] as const) {
          const { where } = conditionOn(info, condition, [row, row]);
          if (!where) continue;
          const found = await mine.select(info.table, info.columns, where);
          expect(found, `${info.name} select, condition ${condition}`).toEqual(row.userId === userId ? [row] : []);
        }
      }
    }
  }
}

describe("ownedBy properties", () => {
  it("knows how to generate rows for every user-owned table", () => {
    expect(TABLES.map((info) => info.name).sort()).toEqual(Object.keys(USER_OWNED_TABLES).sort());
    for (const info of TABLES) expect(info.changeKeys.length, `${info.name} has a column to change`).toBeGreaterThan(0);
  });

  it(
    "reads only the caller's rows, and writes leave every other user's rows as they were",
    async () => {
      await fc.assert(
        fc.asyncProperty(scenario, async ({ rows, calls }) => {
          await clearTables();
          for (const [index, tables] of rows.entries()) {
            const userId = userIds[index]!;
            const existing: Record<string, Row[]> = {};
            for (const info of TABLES) {
              for (const planned of tables[info.name] ?? []) {
                const row = buildRow(info, planned, existing);
                if (!row) continue;
                await db()
                  .insert(info.table)
                  .values({ ...row, userId } as never);
                (existing[info.name] ??= []).push(row);
              }
            }
          }
          let before = await snapshot();
          await expectScopedReads(before, true);

          for (const [step, planned] of calls.entries()) {
            const info = TABLES.find((candidate) => candidate.name === planned.table)!;
            const callerId = userIds[planned.caller]!;
            const otherId = userIds[(planned.caller + planned.other) % USERS]!;
            const mine = ownedBy(db(), callerId);
            const inTable = before[info.name]!;
            const targets = inTable.length === 0 ? [] : planned.targets.map((pick) => inTable[pick % inTable.length]!);
            const { where, matches } = conditionOn(info, planned.condition, targets);
            /** The caller's rows the condition matches: the only rows the call may touch. */
            const matched = inTable.filter((row) => row.userId === callerId && matches(row));
            const label = `call ${step}: ${planned.kind} on ${info.name}, condition ${planned.condition}`;
            let planted: string | null = null;

            switch (planned.kind) {
              case "update":
                await mine.update(info.table, planned.change, where);
                break;
              case "steal":
                await mine.update(info.table, { ...planned.change, userId: otherId }, where);
                break;
              case "delete":
                await mine.delete(info.table, where);
                break;
              case "plant": {
                const row = buildRow(info, planned.row, ownRows(before, callerId));
                if (!row || (info.onePerUser && inTable.some((existing) => existing.userId === callerId))) break;
                planted = String(row.id);
                await mine.insert(info.table, { ...row, userId: otherId } as never);
                break;
              }
            }

            const after = await snapshot();
            // Round trip: every other user's rows, in every table, read the same before and after.
            for (const userId of userIds.filter((id) => id !== callerId)) {
              expect(ownRows(after, userId), `${label}: another user's rows`).toEqual(ownRows(before, userId));
            }
            // And the call did what it says to the caller's own rows, so the check above isn't vacuous.
            const callerRows = after[info.name]!.filter((row) => row.userId === callerId);
            const matchedIds = new Set(matched.map((row) => row.id));
            if (planned.kind === "delete") {
              expect(
                callerRows.filter((row) => matchedIds.has(row.id)),
                label,
              ).toEqual([]);
            } else if (planned.kind === "plant") {
              if (planted)
                expect(
                  callerRows.map((row) => row.id),
                  label,
                ).toContain(planted);
            } else {
              const changed = callerRows.filter((row) => matchedIds.has(row.id));
              expect(changed.length, label).toBe(matched.length);
              for (const row of changed) expect(row, label).toMatchObject(planned.change);
            }

            await expectScopedReads(after, false);
            before = after;
          }
        }),
        propertyRun(25),
      );
    },
    PROPERTY_TIMEOUT_MS,
  );
});
