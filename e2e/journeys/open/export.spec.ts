/** T6. The account's CSV export: everything stored about the user, and nothing about anyone else. */
import { download, expect, exportSection, test } from "../../fixtures.ts";

test("export: the file holds the user's account and rows, no secrets, and nobody else's rows", async ({
  page,
  context,
  accounts,
}) => {
  const first = await accounts.createSignedIn({ name: "Test Exporter" });
  const note = `Export me ${first.email}`;

  await test.step("a note added on the dashboard shows in the notes list", async () => {
    await page.goto("/dashboard");
    await page.getByLabel("New note").fill(note);
    await page.getByRole("button", { name: "Add note" }).click();
    await expect(page.getByRole("list", { name: "Your notes" }).getByText(note)).toBeVisible();
  });

  await test.step("“Download my data” gives my-data-<today>.csv with the account and the note", async () => {
    await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Account" }).click();
    const before = new Date().toISOString().slice(0, 10);
    const { filename, text } = await download(page, "Download my data");
    const after = new Date().toISOString().slice(0, 10);
    expect([`my-data-${before}.csv`, `my-data-${after}.csv`], "the file is named for today (UTC)").toContain(filename);

    for (const section of ["account", "sessions", "sign_in_methods", "note", "purchase"]) {
      expect(() => exportSection(text, section), `the export has a ${section} section`).not.toThrow();
    }
    expect(exportSection(text, "account")).toEqual([
      expect.objectContaining({ email: first.email, name: "Test Exporter" }),
    ]);
    expect(
      exportSection(text, "note").map((row) => row.body),
      "the export's note rows",
    ).toEqual([note]);

    // Never the password hash or a session token.
    expect(Object.keys(exportSection(text, "sign_in_methods")[0] ?? {})).not.toContain("password");
    expect(Object.keys(exportSection(text, "sessions")[0] ?? {})).not.toContain("token");
    const session = (await context.cookies()).find((cookie) => cookie.name.endsWith("session_token"));
    const token = decodeURIComponent(session?.value ?? "").split(".")[0] ?? "";
    expect(token.length, "the browser holds a session token to look for").toBeGreaterThan(10);
    expect(text, "the export never contains the session token").not.toContain(token);
  });

  await test.step("another user's export has none of the first user's rows", async () => {
    const second = await accounts.createSignedIn({ name: "Test Other" });
    await page.goto("/account");
    await expect(page.getByText(second.email), "now signed in as the second user").toBeVisible();
    const { text } = await download(page, "Download my data");
    expect(exportSection(text, "account")).toEqual([expect.objectContaining({ email: second.email })]);
    expect(text, "the second user's file has nothing of the first user's").not.toContain(first.email);
    expect(exportSection(text, "note")).toEqual([]);
  });
});
