export type StatusEmailResult = "sent" | "failed" | "disabled" | "skipped" | "unchanged";

export type StatusChange = {
  ticketId: string;
  title: string;
  createdBy?: string;
  previousStatus: string;
  status: string;
  changedAt: Date;
};

type ReporterLookup = (id: string) => Promise<{ email: string } | null>;

// Only accept a single plain email address, not a recipient list or display name.
const EMAIL_PATTERN = /^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

/**
 * Send one notification for an actual, persisted transition.
 * The recipient is looked up using the ticket's creator, never request input.
 * The status update must remain successful even if email delivery fails.
 */
export async function sendTicketStatusEmail(
  change: StatusChange,
  findReporter: ReporterLookup,
  env = process.env,
  request: typeof fetch = fetch,
): Promise<StatusEmailResult> {
  if (change.previousStatus === change.status) return "unchanged";

  const webhookUrl = env.N8N_STATUS_EMAIL_WEBHOOK_URL?.trim();
  const secret = env.N8N_STATUS_EMAIL_WEBHOOK_SECRET?.trim();
  if (!webhookUrl && !secret) return "disabled";
  if (!webhookUrl || !secret) return "failed";

  // Older tickets without a creator cannot safely be sent to anyone.
  if (!change.createdBy || !/^[a-f0-9]{24}$/i.test(change.createdBy)) return "skipped";

  try {
    const reporter = await findReporter(change.createdBy);
    const email = reporter?.email?.trim();
    if (!email || email.length > 254 || !EMAIL_PATTERN.test(email)) return "skipped";

    const response = await request(webhookUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${secret}`,
      },
      body: JSON.stringify({
        event: "ticket.status_changed",
        ticketId: change.ticketId,
        title: change.title,
        previousStatus: change.previousStatus,
        status: change.status,
        changedAt: change.changedAt.toISOString(),
        recipientEmail: email,
      }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
      cache: "no-store",
    });

    // WF07 status-email branch responds only after the SMTP node has accepted the message.
    // Do not assume a generic webhook HTTP 200 means an email was sent.
    if (!response.ok) return "failed";
    const result = await response.json();
    return result?.sent === true ? "sent" : "failed";
  } catch {
    // Do not log webhook credentials, recipient addresses or message contents.
    // Avoid automatic retries after an ambiguous timeout (the email may already be sent).
    return "failed";
  }
}
