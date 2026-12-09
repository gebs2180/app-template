/** The SQL behind scripts/create-admin.ts. No Node imports, so a test can run it against a real D1. */

const quote = (value: string) => `'${value.replaceAll("'", "''")}'`;

export function buildAdminSql(input: { email: string; passwordHash: string; now: number }): string {
  const email = quote(input.email.trim().toLowerCase());
  const { now } = input;
  const owner = `(SELECT id FROM user WHERE email = ${email})`;
  const statements = [
    `INSERT INTO user (id, name, email, email_verified, created_at, updated_at) SELECT ${quote(crypto.randomUUID())}, 'Admin', ${email}, 1, ${now}, ${now} WHERE NOT EXISTS (SELECT 1 FROM user WHERE email = ${email});`,
    `UPDATE user SET email_verified = 1, updated_at = ${now} WHERE email = ${email};`,
    `DELETE FROM session WHERE user_id IN ${owner};`,
    `DELETE FROM account WHERE provider_id = 'credential' AND user_id IN ${owner};`,
    `INSERT INTO account (id, account_id, provider_id, user_id, password, created_at, updated_at) SELECT ${quote(crypto.randomUUID())}, id, 'credential', id, ${quote(input.passwordHash)}, ${now}, ${now} FROM user WHERE email = ${email};`,
  ];
  return `${statements.join("\n")}\n`;
}
