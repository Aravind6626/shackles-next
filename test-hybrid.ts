import * as dotenv from 'dotenv';
dotenv.config();

const resendApiKey = process.env.RESEND_API_KEY;

async function sendViaResend(to: string, subject: string, html: string): Promise<{ success: boolean; error?: string }> {
  if (!resendApiKey) return { success: false, error: 'Resend API key not configured' };
  try {
    const payload: Record<string, unknown> = {
      from: process.env.RESEND_FROM_EMAIL || 'noreply@shackles.com',
      to,
      subject,
      html,
    };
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

async function run() {
    console.log("Testing sendViaResend directly:");
    console.log("API Key:", resendApiKey ? "Exists" : "Missing");
    console.log("From:", process.env.RESEND_FROM_EMAIL);
    const result = await sendViaResend("test@example.com", "Test Hybrid", "<p>Hi</p>");
    console.log("Result:", result);
}
run();
