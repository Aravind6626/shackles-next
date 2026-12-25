/**
 * Email template: Paper Selection Result
 * Sent to all team members when admin publishes selection results.
 * Two variants: SELECTED (with presentation submission CTA) and REJECTED.
 */

import { wrapEmailLayout } from '@/lib/email';

export type PaperSelectionResultEmailData = {
  memberName: string;
  teamName: string;
  eventName: string;
  selectionStatus: 'SELECTED' | 'REJECTED';
  selectionNote?: string;
  presentationDeadline?: string;
  dashboardUrl: string;
  isLeader: boolean;
};

export function buildPaperSelectionResultEmail(data: PaperSelectionResultEmailData): string {
  if (data.selectionStatus === 'SELECTED') {
    return buildSelectedEmail(data);
  }
  return buildRejectedEmail(data);
}

function buildSelectedEmail(data: PaperSelectionResultEmailData): string {
  const deadlineBlock = data.presentationDeadline
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0;background-color:#f0fdf4;border:1px solid #bbf7d0;border-radius:10px;">
         <tr>
           <td align="center" style="padding:16px 14px;">
             <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#166534;">Presentation Deadline</p>
             <p style="margin:0;font-size:18px;font-weight:700;color:#15803d;">${data.presentationDeadline}</p>
           </td>
         </tr>
       </table>`
    : '';

  const ctaBlock = data.isLeader
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px auto 0;">
         <tr>
           <td align="center" style="border-radius:8px;background-color:#111827;">
             <a href="${data.dashboardUrl}"
                style="display:inline-block;padding:12px 28px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
               Upload Presentation
             </a>
           </td>
         </tr>
       </table>
       <p style="margin:10px 0 0;font-size:12px;color:#6b7280;text-align:center;">
         Upload your presentation directly on your dashboard.
       </p>`
    : `<div style="margin-top:16px;padding:14px 16px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;line-height:1.6;color:#374151;">
         Your <strong style="color:#111827;">Team Leader</strong> will upload the presentation file.
         Please coordinate with your team.
       </div>`;

  const noteBlock = data.selectionNote
    ? `<div style="margin:16px 0;padding:12px 16px;background-color:#f0fdf4;border-radius:8px;border-left:3px solid #22c55e;">
         <p style="margin:0;font-size:12px;font-weight:600;color:#166534;">Note from reviewers:</p>
         <p style="margin:6px 0 0;font-size:13px;line-height:1.5;color:#374151;">${data.selectionNote}</p>
       </div>`
    : '';

  return wrapEmailLayout(
    'Abstract Selected — Shackles Symposium',
    `<span style="display:inline-block;padding:4px 12px;border-radius:999px;background-color:#f0fdf4;border:1px solid #bbf7d0;font-size:11px;font-weight:700;color:#15803d;margin-bottom:12px;">SELECTED ✓</span>
     <h2 style="margin:0 0 6px;font-size:22px;line-height:1.3;color:#111827;">🎉 Congratulations! Abstract Selected</h2>
     <p style="margin:0 0 18px;font-size:13px;color:#6b7280;">Your abstract has been selected for presentation.</p>

     <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#374151;">Dear ${data.memberName},</p>
     <p style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#374151;">
       We are pleased to inform you that your team <strong>${data.teamName}</strong>'s abstract for <strong>${data.eventName}</strong>
       has been <strong style="color:#15803d;">selected</strong>!
     </p>

     ${noteBlock}

     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td style="padding:16px;">
           <p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#6b7280;">Next Steps</p>
           <ol style="margin:0;padding-left:20px;font-size:13px;color:#374151;line-height:1.8;">
             <li>Prepare your full presentation (PDF or PowerPoint, max 30MB)</li>
             <li>Go to your team dashboard on the website</li>
             <li>Upload the document directly before the deadline</li>
           </ol>
         </td>
       </tr>
     </table>

     ${deadlineBlock}
     ${ctaBlock}`
  );
}

function buildRejectedEmail(data: PaperSelectionResultEmailData): string {
  const noteBlock = data.selectionNote
    ? `<div style="margin:16px 0;padding:12px 16px;background-color:#fef2f2;border-radius:8px;border-left:3px solid #ef4444;">
         <p style="margin:0;font-size:12px;font-weight:600;color:#991b1b;">Feedback from reviewers:</p>
         <p style="margin:6px 0 0;font-size:13px;line-height:1.5;color:#374151;">${data.selectionNote}</p>
       </div>`
    : '';

  return wrapEmailLayout(
    'Abstract Review Result — Shackles Symposium',
    `<h2 style="margin:0 0 6px;font-size:22px;line-height:1.3;color:#111827;">Abstract Review Result</h2>
     <p style="margin:0 0 18px;font-size:13px;color:#6b7280;">Thank you for your submission.</p>

     <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#374151;">Dear ${data.memberName},</p>
     <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#374151;">
       Thank you for submitting your abstract for <strong>${data.eventName}</strong> on behalf of team <strong>${data.teamName}</strong>.
     </p>
     <p style="margin:0 0 14px;font-size:14px;line-height:1.6;color:#374151;">
       After careful review, we regret to inform you that your abstract was <strong style="color:#dc2626;">not selected</strong> for presentation this time.
     </p>

     ${noteBlock}

     <p style="margin:16px 0 0;font-size:13px;line-height:1.6;color:#4b5563;">
       We appreciate your effort and encourage you to participate in other events. Keep up the great work!
     </p>

     <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">
       <tr>
         <td align="center" style="border-radius:8px;background-color:#111827;">
           <a href="${data.dashboardUrl}"
              style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;">
             View Dashboard
           </a>
         </td>
       </tr>
     </table>`
  );
}
