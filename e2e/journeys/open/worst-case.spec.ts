/**
 * Worst-case data: the main screens filled with hard but plausible values (e2e/harness/worst-case.ts, from
 * docs/worst-case-values.md), looked at empty, with one row and with many. Nothing may stick out of the window or be
 * cut off, every row shows its text, and the export gives every value back unchanged.
 */
import { download, expect, exportSection, test } from "../../fixtures.ts";
import { findOverflow, LONG_NAME, longEmail, WORST_CASE_TEXTS } from "../../harness/worst-case.ts";

/** Enough rows that the dashboard shows its limit (50) and more are stored. */
const FILLER_NOTES = 30;

test("worst case: long, right-to-left and emoji values fit the screens and come back unchanged", async ({
  page,
  accounts,
}) => {
  test.setTimeout(90_000);
  const account = await accounts.createSignedIn({ name: LONG_NAME, email: longEmail() });
  const notes = page.getByRole("list", { name: "Your notes" });
  const added: string[] = [];

  await test.step("the empty dashboard fits the window", async () => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Hello, ${LONG_NAME}`);
    await expect(page.getByText(account.email)).toBeVisible();
    await expect(page.getByText("No notes yet.")).toBeVisible();
    expect.soft(await findOverflow(page), "what sticks out of the empty dashboard").toEqual([]);
  });

  await test.step("with one note the dashboard still fits", async () => {
    const first = WORST_CASE_TEXTS.find((text) => text.includes("@")) ?? LONG_NAME;
    await page.getByLabel("New note").fill(first);
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(notes.getByText(first, { exact: true })).toBeVisible();
    added.push(first);
    expect.soft(await findOverflow(page), "what sticks out with one note").toEqual([]);
  });

  await test.step("with many notes every worst-case value shows in full and nothing sticks out", async () => {
    // Fillers first, then the worst-case values, so those are the newest and on the page.
    for (let index = 1; index <= FILLER_NOTES; index++) {
      const body = `Filler note ${index}`;
      const response = await page.request.post("/dashboard", { form: { intent: "add-note", body } });
      expect(response.ok(), `seeding: "${body}" was saved`).toBe(true);
      added.push(body);
    }
    for (const body of WORST_CASE_TEXTS) {
      const response = await page.request.post("/dashboard", { form: { intent: "add-note", body } });
      expect(response.ok(), `seeding: "${body}" was saved`).toBe(true);
      added.push(body);
    }
    await page.goto("/dashboard");
    await expect(notes.getByRole("listitem"), "the dashboard shows its 50 newest notes").toHaveCount(50);
    for (const text of WORST_CASE_TEXTS) {
      await expect(notes.getByText(text, { exact: true }), `the note "${text}" shows`).toBeVisible();
    }
    expect.soft(await findOverflow(page), "what sticks out with many notes").toEqual([]);
  });

  await test.step("the account page shows the long name and address and fits the window", async () => {
    await page.goto("/account");
    await expect(page.getByText(LONG_NAME).first()).toBeVisible();
    await expect(page.getByText(account.email).first()).toBeVisible();
    expect.soft(await findOverflow(page), "what sticks out of the account page").toEqual([]);
  });

  await test.step("the export gives back the name, the address and every note unchanged", async () => {
    const { text } = await download(page, "Download my data");
    expect(exportSection(text, "account")).toEqual([
      expect.objectContaining({ name: LONG_NAME, email: account.email }),
    ]);
    expect(
      exportSection(text, "note")
        .map((row) => row.body)
        .sort(),
      "every note, exactly as typed",
    ).toEqual([...added].sort());
  });
});
