/** Transactional email content. Plain text first; the HTML is a minimal, accessible version of the same words. */

export interface EmailContent {
  subject: string;
  text: string;
  html: string;
}

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function layout(options: { heading: string; intro: string; action: string; url: string; outro: string }): string {
  const url = escapeHtml(options.url);
  return `<!doctype html>
<html lang="en">
  <body style="margin:0;padding:24px;background:#f7f6f2;color:#1f1e1b;font-family:system-ui,-apple-system,'Segoe UI',sans-serif;font-size:16px;line-height:1.5">
    <main style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:8px;padding:32px">
      <h1 style="margin:0 0 16px;font-size:22px;line-height:1.3">${escapeHtml(options.heading)}</h1>
      <p style="margin:0 0 24px">${escapeHtml(options.intro)}</p>
      <p style="margin:0 0 24px"><a href="${url}" style="display:inline-block;background:#1f3a8a;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:600">${escapeHtml(options.action)}</a></p>
      <p style="margin:0 0 8px;font-size:14px">If the button doesn't work, paste this link into your browser:</p>
      <p style="margin:0 0 24px;font-size:14px;word-break:break-all"><a href="${url}" style="color:#1f3a8a">${url}</a></p>
      <p style="margin:0;font-size:14px;color:#55524a">${escapeHtml(options.outro)}</p>
    </main>
  </body>
</html>`;
}

export function verificationEmail({ appName, url }: { appName: string; url: string }): EmailContent {
  const intro = `Confirm your email address to finish creating your ${appName} account.`;
  const outro = "The link expires in 1 hour. If you didn't sign up, ignore this email.";
  return {
    subject: `Confirm your email for ${appName}`,
    text: `${intro}\n\nConfirm your email: ${url}\n\n${outro}\n`,
    html: layout({ heading: "Confirm your email", intro, action: "Confirm email", url, outro }),
  };
}

/**
 * After the address is confirmed: the account is ready, where to start, and how to reach a person. Replies go to
 * SUPPORT_EMAIL (the mailer's Reply-To). Adapted from Counterlot's shop welcome.
 */
export function welcomeEmail({
  appName,
  url,
  canReply,
}: {
  appName: string;
  url: string;
  /** Whether replies reach someone (SUPPORT_EMAIL is set). */
  canReply: boolean;
}): EmailContent {
  const intro = `Your ${appName} account is ready. Everything you add is yours: you can download it or delete it from your account page at any time.`;
  const outro = `${canReply ? "Something not working, or missing? Reply to this email. " : ""}You're getting this because you created an account with this address.`;
  return {
    subject: `Welcome to ${appName}`,
    text: `${intro}\n\nOpen ${appName}: ${url}\n\n${outro}\n`,
    html: layout({ heading: `Welcome to ${appName}`, intro, action: `Open ${appName}`, url, outro }),
  };
}

export function passwordResetEmail({ appName, url }: { appName: string; url: string }): EmailContent {
  const intro = `Someone asked to reset the password for your ${appName} account.`;
  const outro =
    "The link expires in 1 hour. If you didn't ask for this, ignore this email: your password stays the same.";
  return {
    subject: `Reset your ${appName} password`,
    text: `${intro}\n\nChoose a new password: ${url}\n\n${outro}\n`,
    html: layout({ heading: "Reset your password", intro, action: "Choose a new password", url, outro }),
  };
}
