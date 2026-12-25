/**
 * email.service.ts
 * High-level email templates using Resend (primary transport).
 * Templates: payment verification, team created, team locked, individual registration.
 * All user-controlled strings are HTML-escaped before injection.
 */

import { sendEmailHybrid, wrapEmailLayout, type InlineAttachment } from '@/lib/email';
import { safeLogError } from '@/lib/safe-log';

const appUrl = process.env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// ─── Payment Verification ─────────────────────────────────────────────────────

export async function sendPaymentVerificationEmail(input: {
  userEmail: string;
  userName: string;
  shacklesId: string;
  packageType: string;
  eventYear: number;
  qrImageUrl?: string;
  qrImageBuffer?: Buffer;
}): Promise<{ success: boolean; error?: string }> {
  const userName = escapeHtml(input.userName);
  const shacklesId = escapeHtml(input.shacklesId);
  const packageLabel = escapeHtml(
    ({ EVENT_ONLY: 'Event Only', WORKSHOP_ONLY: 'Workshop Only', COMBO: 'Combo (Events & Workshops)' } as Record<string, string>)[input.packageType] ?? input.packageType
  );
  const dashboardUrl = `${appUrl}/userDashboard`;

  // Prefer public URL; otherwise attach QR PNG inline via CID (works in SMTP & Resend)
  const attachments: InlineAttachment[] = [];
  let qrSrc: string | null = input.qrImageUrl || null;
  if (!qrSrc && input.qrImageBuffer) {
    const cid = 'participant-qr';
    qrSrc = `cid:${cid}`;
    attachments.push({
      filename: `${input.shacklesId}-qr.png`,
      content: input.qrImageBuffer,
      contentType: 'image/png',
      cid,
    });
  }
  const qrSection = qrSrc
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
         <tr>
           <td align="center" style="padding:20px 16px;">
             <p style="margin:0 0 12px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#6b7280;">Your Event QR Code</p>
             <div style="display:inline-block;padding:12px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:10px;">
               <img src="${qrSrc}" alt="Your QR Code" width="200" height="200"
                    style="display:block;width:200px;max-width:100%;height:auto;border:0;" />
             </div>
             <p style="margin:12px 0 0;font-size:12px;line-height:1.5;color:#6b7280;">Show this QR code at all check-in and kit stations.</p>
           </td>
         </tr>
       </table>`
    : `<p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">
         Your QR code is ready on your dashboard. You'll need it at all stations for kit collection, attendance, and event access.
       </p>`;

  const html = wrapEmailLayout(
    `Payment Verified — Shackles Symposium ${input.eventYear}`,
    `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;color:#111827;">Payment Verified ✓</h2>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
       Hi <strong>${userName}</strong>, your payment for Shackles Symposium ${input.eventYear} has been verified.
     </p>

     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td align="center" style="padding:18px 14px;">
           <p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#6b7280;">Your Shackles ID</p>
           <div style="display:inline-block;padding:10px 18px;background-color:#111827;color:#ffffff;border-radius:8px;font-family:Consolas,'Courier New',monospace;font-size:22px;font-weight:700;letter-spacing:2px;white-space:nowrap;">${shacklesId}</div>
         </td>
       </tr>
     </table>

     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td style="padding:16px;">
           <p style="margin:0 0 10px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#6b7280;">Registration Summary</p>
           <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
             <tr>
               <td style="padding:8px 0;font-size:13px;color:#6b7280;border-bottom:1px solid #e5e7eb;">Pass Package</td>
               <td align="right" style="padding:8px 0;font-size:13px;font-weight:600;color:#111827;border-bottom:1px solid #e5e7eb;">${packageLabel}</td>
             </tr>
             <tr>
               <td style="padding:8px 0 0;font-size:13px;color:#6b7280;">Edition Year</td>
               <td align="right" style="padding:8px 0 0;font-size:13px;font-weight:600;color:#111827;">${input.eventYear}</td>
             </tr>
           </table>
         </td>
       </tr>
     </table>

     ${qrSection}

     <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">
       <tr>
         <td align="center" style="border-radius:8px;background-color:#111827;">
           <a href="${dashboardUrl}"
              style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
             View Dashboard
           </a>
         </td>
       </tr>
     </table>`
  );

  try {
    return await sendEmailHybrid(
      input.userEmail,
      `Payment Verified — Shackles Symposium ${input.eventYear}`,
      html,
      attachments.length ? attachments : undefined
    );
  } catch (err) {
    safeLogError('sendPaymentVerificationEmail error', err, { email: input.userEmail });
    return { success: false, error: 'Failed to send payment verification email' };
  }
}

// ─── Team Created (leader email) ──────────────────────────────────────────────

export async function sendTeamCreatedEmail(input: {
  leaderEmail: string;
  leaderName: string;
  teamName: string;
  eventName: string;
  teamCode: string;
  joinCode: string;
  joinUrl: string;
}): Promise<{ success: boolean; error?: string }> {
  const leaderName = escapeHtml(input.leaderName);
  const teamName = escapeHtml(input.teamName);
  const eventName = escapeHtml(input.eventName);
  const teamCode = escapeHtml(input.teamCode);
  const joinCode = escapeHtml(input.joinCode);
  const joinUrl = escapeHtml(input.joinUrl);

  const html = wrapEmailLayout(
    `Team Created: ${input.teamName} — ${input.eventName}`,
    `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;color:#111827;">Team Created 🎉</h2>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
       Hi <strong>${leaderName}</strong>, your team <strong>${teamName}</strong> for <strong>${eventName}</strong> has been created!
     </p>

     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td width="50%" align="center" style="padding:16px 8px;border-right:1px solid #e5e7eb;">
           <p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#6b7280;">Team Code</p>
           <p style="margin:0;font-family:Consolas,'Courier New',monospace;font-size:18px;font-weight:700;letter-spacing:1.5px;color:#111827;white-space:nowrap;">${teamCode}</p>
         </td>
         <td width="50%" align="center" style="padding:16px 8px;">
           <p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#6b7280;">Join Code</p>
           <p style="margin:0;font-family:Consolas,'Courier New',monospace;font-size:18px;font-weight:700;letter-spacing:1.5px;color:#111827;white-space:nowrap;">${joinCode}</p>
         </td>
       </tr>
     </table>

     <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">
       Share this code with your teammates, or send them the join link below:
     </p>
     <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;">
       <tr>
         <td align="center" style="border-radius:8px;background-color:#111827;">
           <a href="${joinUrl}"
              style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
             Join Link
           </a>
         </td>
       </tr>
     </table>

     <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">
       Once all members have joined, lock your team from the event page to finalise registration.
     </p>`
  );

  try {
    return await sendEmailHybrid(input.leaderEmail, `Team Created: ${input.teamName} — ${input.eventName}`, html);
  } catch (err) {
    safeLogError('sendTeamCreatedEmail error', err, { email: input.leaderEmail });
    return { success: false, error: 'Failed to send team created email' };
  }
}

// ─── Team Locked (all members) ────────────────────────────────────────────────

export async function sendTeamLockedEmail(input: {
  memberEmail: string;
  memberName: string;
  teamName: string;
  eventName: string;
  teamCode: string;
  teamId: string;
  submissionUrl?: string | null;
  submissionDeadline?: Date | null;
}): Promise<{ success: boolean; error?: string }> {
  const memberName = escapeHtml(input.memberName);
  const teamName = escapeHtml(input.teamName);
  const eventName = escapeHtml(input.eventName);
  const teamCode = escapeHtml(input.teamCode);

  let submissionBlock = '';
  if (input.submissionUrl) {
    const deadlineText = input.submissionDeadline
      ? `by <strong>${input.submissionDeadline.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}</strong>`
      : 'as soon as possible';

    submissionBlock = `
      <div style="margin-top:24px;padding:20px;border:1px solid #e0e0e0;border-radius:8px;background:#fefefe">
        <h3 style="margin:0 0 12px;font-size:16px;color:#d32f2f">Next Steps: Submit Your Document</h3>
        <p style="margin:0 0 16px;font-size:14px;color:#333">
          This event requires a document submission. Please ensure you upload your abstract/presentation ${deadlineText}.
        </p>
        <a href="${appUrl}/submit-abstract/${input.teamId}"
           style="display:inline-block;padding:10px 20px;background:#000;color:#fff;text-decoration:none;border-radius:6px;font-size:14px;font-weight:600">
          Upload Submission
        </a>
      </div>
    `;
  }

  const html = wrapEmailLayout(
    `Registration Confirmed: ${input.eventName} — Shackles`,
    `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;color:#111827;">Team Registration Confirmed ✓</h2>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
       Hi <strong>${memberName}</strong>, your team <strong>${teamName}</strong> is now locked in for <strong>${eventName}</strong>.
     </p>
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td align="center" style="padding:14px;">
           <p style="margin:0 0 6px;font-size:11px;font-weight:700;letter-spacing:1.2px;text-transform:uppercase;color:#6b7280;">Team Code</p>
           <p style="margin:0;font-family:Consolas,'Courier New',monospace;font-size:20px;font-weight:700;letter-spacing:2px;color:#111827;white-space:nowrap;">${teamCode}</p>
         </td>
       </tr>
     </table>

     ${submissionBlock}

     <p style="margin:20px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">See you at the event!</p>`
  );

  try {
    return await sendEmailHybrid(input.memberEmail, `Registration Confirmed: ${input.eventName} — Shackles`, html);
  } catch (err) {
    safeLogError('sendTeamLockedEmail error', err, { email: input.memberEmail });
    return { success: false, error: 'Failed to send team locked email' };
  }
}

// ─── Individual Event Registration ───────────────────────────────────────────

export async function sendEventRegistrationEmail(input: {
  userEmail: string;
  userName: string;
  eventName: string;
}): Promise<{ success: boolean; error?: string }> {
  const userName = escapeHtml(input.userName);
  const eventName = escapeHtml(input.eventName);

  const html = wrapEmailLayout(
    `Registered: ${input.eventName} — Shackles Symposium`,
    `<h2 style="margin:0 0 8px;font-size:22px;line-height:1.3;color:#111827;">You're registered! 🎉</h2>
     <p style="margin:0;font-size:14px;line-height:1.6;color:#374151;">
       Hi <strong>${userName}</strong>, you're all set for <strong>${eventName}</strong>.
     </p>
     <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">
       Thanks for registering. See you at the event!
     </p>`
  );

  try {
    return await sendEmailHybrid(input.userEmail, `Registered: ${input.eventName} — Shackles Symposium`, html);
  } catch (err) {
    safeLogError('sendEventRegistrationEmail error', err, { email: input.userEmail });
    return { success: false, error: 'Failed to send registration email' };
  }
}

// ─── Abstract Upload Request (Paper Presentation) ────────────────────────────

export async function sendAbstractUploadRequestEmail(input: {
  memberEmail: string;
  memberName: string;
  teamId: string;
  teamName: string;
  eventName: string;
  abstractDeadline?: Date | null;
  isLeader: boolean;
}): Promise<{ success: boolean; error?: string }> {
  const memberName = escapeHtml(input.memberName);
  const teamName = escapeHtml(input.teamName);
  const eventName = escapeHtml(input.eventName);
  const uploadUrl = `${appUrl}/submit-abstract/${input.teamId}`;

  const deadlineText = input.abstractDeadline
    ? input.abstractDeadline.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    : undefined;

  const { buildAbstractUploadRequestEmail } = await import('@/server/email/templates/abstract-upload-request');
  const html = buildAbstractUploadRequestEmail({
    memberName,
    teamName,
    eventName,
    abstractDeadline: deadlineText,
    dashboardUrl: uploadUrl,
    isLeader: input.isLeader,
  });

  try {
    return await sendEmailHybrid(input.memberEmail, `Submit Your Abstract: ${input.eventName} — Shackles`, html);
  } catch (err) {
    safeLogError('sendAbstractUploadRequestEmail error', err, { email: input.memberEmail });
    return { success: false, error: 'Failed to send abstract upload request email' };
  }
}

// ─── Paper Selection Result ──────────────────────────────────────────────────

export async function sendPaperSelectionResultEmail(input: {
  memberEmail: string;
  memberName: string;
  teamId: string;
  teamName: string;
  eventName: string;
  selectionStatus: 'SELECTED' | 'REJECTED';
  selectionNote?: string | null;
  presentationDeadline?: Date | null;
  isLeader: boolean;
}): Promise<{ success: boolean; error?: string }> {
  const memberName = escapeHtml(input.memberName);
  const teamName = escapeHtml(input.teamName);
  const eventName = escapeHtml(input.eventName);
  const dashboardUrl = `${appUrl}/submit-abstract/${input.teamId}`;

  const presentationDeadlineText = input.presentationDeadline
    ? input.presentationDeadline.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })
    : undefined;

  const { buildPaperSelectionResultEmail } = await import('@/server/email/templates/paper-selection-result');
  const html = buildPaperSelectionResultEmail({
    memberName,
    teamName,
    eventName,
    selectionStatus: input.selectionStatus,
    selectionNote: input.selectionNote ? escapeHtml(input.selectionNote) : undefined,
    presentationDeadline: presentationDeadlineText,
    dashboardUrl,
    isLeader: input.isLeader,
  });

  const subject = input.selectionStatus === 'SELECTED'
    ? `🎉 Abstract Selected: ${input.eventName} — Shackles`
    : `Abstract Review Result: ${input.eventName} — Shackles`;

  try {
    return await sendEmailHybrid(input.memberEmail, subject, html);
  } catch (err) {
    safeLogError('sendPaperSelectionResultEmail error', err, { email: input.memberEmail });
    return { success: false, error: 'Failed to send paper selection result email' };
  }
}