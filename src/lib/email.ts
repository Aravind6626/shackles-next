import nodemailer, { type Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport";
import { safeLogError, safeLogInfo } from '@/lib/safe-log';

export type InlineAttachment = {
  filename: string;
  content: Buffer;
  contentType: string;
  cid: string; // Content-ID for inline reference: <img src="cid:xxx">
};

const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';
const supportEmail = process.env.SUPPORT_EMAIL || 'support@shackles.com';
const resendApiKey = process.env.RESEND_API_KEY;
const smtpHost = process.env.SMTP_HOST || '';
const smtpPort = Number(process.env.SMTP_PORT || 587);
const smtpSecure = process.env.SMTP_SECURE === 'true';
const smtpUser = process.env.SMTP_USER || '';
const smtpPass = process.env.SMTP_PASS || '';
const fromAddress = process.env.SMTP_FROM || '"Shackles Symposium" <noreply@shacklessymposium.com>';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Shared mobile-responsive, table-based HTML email wrapper.
 * Works consistently across Gmail mobile, Outlook, and Apple Mail.
 */
export function wrapEmailLayout(title: string, bodyHtml: string): string {
  const safeSupportEmail = escapeHtml(supportEmail);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4f6;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#111827;-webkit-text-size-adjust:100%;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f3f4f6;">
    <tr>
      <td align="center" style="padding:20px 12px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:520px;width:100%;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:24px 20px;">
              ${bodyHtml}
              <p style="margin:24px 0 0;padding-top:16px;border-top:1px solid #e5e7eb;font-size:12px;line-height:1.5;color:#6b7280;">
                Questions? <a href="mailto:${safeSupportEmail}" style="color:#111827;text-decoration:underline;">${safeSupportEmail}</a>
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

// Lazy-create transporter only when first needed
let _transporter: Transporter | null = null;
function getTransporter(): Transporter {
  if (!_transporter) {
    if (!smtpHost) throw new Error('SMTP_HOST is not configured');
    _transporter = nodemailer.createTransport({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure,
      auth: { user: smtpUser, pass: smtpPass },
    });
  }
  return _transporter;
}

async function sendViaResend(to: string, subject: string, html: string, attachments?: InlineAttachment[]): Promise<{ success: boolean; error?: string }> {
  if (!resendApiKey) return { success: false, error: 'Resend API key not configured' };
  try {
    const payload: Record<string, unknown> = {
      from: process.env.RESEND_FROM_EMAIL || 'noreply@shackles.com',
      to,
      subject,
      html,
    };

    if (attachments?.length) {
      payload.attachments = attachments.map((a) => ({
        filename: a.filename,
        content: a.content.toString('base64'),
        content_type: a.contentType,
      }));
      // Resend doesn't support CID natively — convert cid refs to base64 data URIs as fallback
      let processedHtml = html;
      for (const a of attachments) {
        processedHtml = processedHtml.replace(
          new RegExp(`cid:${a.cid}`, 'g'),
          `data:${a.contentType};base64,${a.content.toString('base64')}`
        );
      }
      payload.html = processedHtml;
      delete payload.attachments; // Use data URI instead for Resend
    }

    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${resendApiKey}`,
      },
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      return { success: false, error: JSON.stringify(err) };
    }
    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

async function sendViaNodemailer(to: string, subject: string, html: string, attachments?: InlineAttachment[]): Promise<{ success: boolean; error?: string }> {
  try {
    const transport = getTransporter();
    const mailAttachments = attachments?.map((a) => ({
      filename: a.filename,
      content: a.content,
      contentType: a.contentType,
      cid: a.cid,
    }));
    await transport.sendMail({ from: fromAddress, to, subject, html, attachments: mailAttachments });
    return { success: true };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

async function sendEmailHybrid(to: string, subject: string, html: string, attachments?: InlineAttachment[]): Promise<{ success: boolean; error?: string }> {
  const provider = process.env.EMAIL_PROVIDER?.split('|')[0]?.trim().toLowerCase();
  const forceResend = provider === 'resend';
  const forceSmtp = provider === 'smtp';

  // Production uses Resend first (with SMTP fallback); dev/test defaults to SMTP unless EMAIL_PROVIDER=resend.
  if (resendApiKey && (forceResend || (!forceSmtp && process.env.NODE_ENV === 'production'))) {
    const result = await sendViaResend(to, subject, html, attachments);
    if (result.success) {
      safeLogInfo('[EMAIL]', `Sent via Resend to ${to}`);
      return { success: true };
    }
    safeLogInfo('[EMAIL] Warning', `Resend failed (${result.error}), falling back to Nodemailer SMTP`);
  }
  const result = await sendViaNodemailer(to, subject, html, attachments);
  if (result.success) {
    safeLogInfo('[EMAIL]', `Sent via Nodemailer to ${to}`);
    return { success: true };
  }
  safeLogError('[EMAIL] Error', new Error(`Email transports failed for ${to}: ${result.error}`));
  return { success: false, error: result.error };
}

// ─── Password Reset ───────────────────────────────────────────────────────────

export async function sendResetEmail(email: string, token: string): Promise<{ success: boolean; error?: string }> {
  const resetLink = `${appUrl}/reset-password?token=${token}`;

  if (process.env.NODE_ENV !== 'production') {
    console.log('--- Reset Link ---');
    console.log(`${email}: ${resetLink}`);
    console.log('-----------------');
  }

  const html = wrapEmailLayout(
    'Reset Your Password — Shackles Symposium',
    `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;color:#111827;">Password Reset</h2>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
       You requested a password reset for your Shackles Symposium account.
     </p>
     <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">
       <tr>
         <td align="center" style="border-radius:8px;background-color:#111827;">
           <a href="${escapeHtml(resetLink)}"
              style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
             Reset Password
           </a>
         </td>
       </tr>
     </table>
     <p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#6b7280;">This link expires in 15 minutes.</p>`
  );

  try {
    return await sendEmailHybrid(email, 'Reset Your Password — Shackles Symposium', html);
  } catch (err) {
    safeLogError('sendResetEmail error', err, { email });
    return { success: false, error: 'Failed to send email' };
  }
}

// ─── Team Invite ──────────────────────────────────────────────────────────────

export async function sendTeamInviteEmail(params: {
  toEmail: string;
  leaderName: string;
  eventName: string;
  teamName: string;
  teamCode: string;
  inviteToken: string;
  expiresAt: Date;
}): Promise<{ success: boolean; inviteLink: string; error?: string }> {
  // Clean join link — no event name in URL (avoids encoding issues)
  const inviteLink = `${appUrl}/events?inviteToken=${encodeURIComponent(params.inviteToken)}&teamCode=${encodeURIComponent(params.teamCode)}`;

  if (process.env.NODE_ENV !== 'production') {
    console.log('--- Team Invite Link ---');
    console.log(`${params.toEmail}: ${inviteLink}`);
    console.log('------------------------');
  }

  const leaderName = escapeHtml(params.leaderName);
  const teamName = escapeHtml(params.teamName);
  const eventName = escapeHtml(params.eventName);
  const teamCode = escapeHtml(params.teamCode);
  const safeInviteLink = escapeHtml(inviteLink);

  const html = wrapEmailLayout(
    `Team Invite: ${params.eventName} — Shackles`,
    `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;color:#111827;">You're invited to join a team!</h2>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
       <strong>${leaderName}</strong> has invited you to join team <strong>${teamName}</strong> for <strong>${eventName}</strong>.
     </p>
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td align="center" style="padding:16px 14px;">
           <p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#6b7280;">Team Code</p>
           <div style="display:inline-block;padding:8px 16px;background-color:#111827;color:#ffffff;border-radius:8px;font-family:Consolas,'Courier New',monospace;font-size:20px;font-weight:700;letter-spacing:2px;white-space:nowrap;">${teamCode}</div>
         </td>
       </tr>
     </table>
     <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">
       Click the button below to open the event page. Log in and the invite will auto-apply.
     </p>
     <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:14px;">
       <tr>
         <td align="center" style="border-radius:8px;background-color:#111827;">
           <a href="${safeInviteLink}"
              style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
             Join Team
           </a>
         </td>
       </tr>
     </table>
     <p style="margin:16px 0 0;font-size:12px;line-height:1.5;color:#6b7280;">
       Invite expires at ${params.expiresAt.toUTCString()}.
     </p>`
  );

  try {
    const result = await sendEmailHybrid(params.toEmail, `Team Invite: ${params.eventName} — Shackles`, html);
    return { ...result, inviteLink };
  } catch (err) {
    safeLogError('sendTeamInviteEmail error', err, { email: params.toEmail });
    return { success: false, error: 'Failed to send invite email', inviteLink };
  }
}

export { sendEmailHybrid };