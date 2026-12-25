/**
 * Email template: Abstract Upload Request
 * Sent to all team members when their team is locked for a Paper Presentation event.
 * Prompts team leader to upload abstract via Google Drive link.
 */

import { wrapEmailLayout } from '@/lib/email';

export type AbstractUploadRequestEmailData = {
  memberName: string;
  teamName: string;
  eventName: string;
  abstractDeadline?: string;
  dashboardUrl: string;
  isLeader: boolean;
};

export function buildAbstractUploadRequestEmail(data: AbstractUploadRequestEmailData): string {
  const deadlineBlock = data.abstractDeadline
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0;background-color:#fef2f2;border:1px solid #fecaca;border-radius:10px;">
         <tr>
           <td align="center" style="padding:16px 14px;">
             <p style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#991b1b;">Submission Deadline</p>
             <p style="margin:0;font-size:18px;font-weight:700;color:#dc2626;">${data.abstractDeadline}</p>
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
               Upload Abstract
             </a>
           </td>
         </tr>
       </table>
       <p style="margin:10px 0 0;font-size:12px;color:#6b7280;text-align:center;">
         Upload your abstract directly on your dashboard.
       </p>`
    : `<div style="margin-top:16px;padding:14px 16px;background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;font-size:13px;line-height:1.6;color:#374151;">
         Your <strong style="color:#111827;">Team Leader</strong> will upload the abstract on behalf of the team.
         Please coordinate with them to ensure timely submission.
       </div>`;

  return wrapEmailLayout(
    'Submit Your Abstract — Shackles Symposium',
    `<h2 style="margin:0 0 6px;font-size:22px;line-height:1.3;color:#111827;">📄 Abstract Submission Required</h2>
     <p style="margin:0 0 18px;font-size:13px;color:#6b7280;">Your team has been locked — now submit your abstract.</p>

     <p style="margin:0 0 12px;font-size:14px;line-height:1.6;color:#374151;">Dear ${data.memberName},</p>
     <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#374151;">
       Your team <strong>${data.teamName}</strong> has been successfully locked for <strong>${data.eventName}</strong>.
       The next step is to submit your abstract.
     </p>

     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f9fafb;border:1px solid #e5e7eb;border-radius:10px;">
       <tr>
         <td style="padding:16px;">
           <p style="margin:0 0 8px;font-size:11px;font-weight:700;letter-spacing:1px;text-transform:uppercase;color:#6b7280;">How to Submit</p>
           <ol style="margin:0;padding-left:20px;font-size:13px;color:#374151;line-height:1.8;">
             <li>Prepare your abstract document (PDF or Word, max 10MB)</li>
             <li>Go to your team dashboard on the website</li>
             <li>Upload the document directly using the upload portal</li>
           </ol>
         </td>
       </tr>
     </table>

     ${deadlineBlock}
     ${ctaBlock}`
  );
}
