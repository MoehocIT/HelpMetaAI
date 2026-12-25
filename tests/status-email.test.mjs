import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
import { sendTicketStatusEmail } from "../src/lib/status-email.ts";

const config = {
  N8N_STATUS_EMAIL_WEBHOOK_URL: "https://n8n.example.test/webhook/ticket-status-email",
  N8N_STATUS_EMAIL_WEBHOOK_SECRET: "test-secret",
};
const change = {
  ticketId: "TCK-demo",
  title: "Không kết nối được Wi-Fi",
  createdBy: "1234567890abcdef12345678",
  previousStatus: "Open",
  status: "In Progress",
  changedAt: new Date("2026-01-01T00:00:00Z"),
};
const lookup = async (id) => {
  assert.equal(id, change.createdBy);
  return { email: "reporter@example.com" };
};
const shouldNotRun = async () => assert.fail("Unexpected lookup or webhook call");
const ok = async () => Response.json({ sent: true });

test("uses the persisted ticket creator and passes only the status notification payload", async () => {
  const result = await sendTicketStatusEmail(change, lookup, config, async (url, options) => {
    assert.equal(url, config.N8N_STATUS_EMAIL_WEBHOOK_URL);
    assert.equal(options.method, "POST");
    assert.equal(options.headers.Authorization, "Bearer test-secret");
    assert.equal(options.redirect, "error");
    assert.deepEqual(JSON.parse(options.body), {
      event: "ticket.status_changed",
      ticketId: change.ticketId,
      title: change.title,
      previousStatus: "Open",
      status: "In Progress",
      changedAt: change.changedAt.toISOString(),
      recipientEmail: "reporter@example.com",
    });
    return Response.json({ sent: true });
  });
  assert.equal(result, "sent");
});

test("resolved and reopened status changes also trigger email", async () => {
  assert.equal(await sendTicketStatusEmail({ ...change, previousStatus: "In Progress", status: "Resolved" }, lookup, config, ok), "sent");
  assert.equal(await sendTicketStatusEmail({ ...change, previousStatus: "Resolved", status: "Open" }, lookup, config, ok), "sent");
});

test("same status does not look up a recipient or call n8n", async () => {
  assert.equal(await sendTicketStatusEmail({ ...change, status: "Open" }, shouldNotRun, config, shouldNotRun), "unchanged");
});

test("missing creator, invalid creator or recipient skips email", async () => {
  assert.equal(await sendTicketStatusEmail({ ...change, createdBy: undefined }, shouldNotRun, config, shouldNotRun), "skipped");
  assert.equal(await sendTicketStatusEmail({ ...change, createdBy: "invalid" }, shouldNotRun, config, shouldNotRun), "skipped");
  assert.equal(await sendTicketStatusEmail(change, async () => null, config, shouldNotRun), "skipped");
  assert.equal(await sendTicketStatusEmail(change, async () => ({ email: "one@example.com,two@example.com" }), config, shouldNotRun), "skipped");
});

test("disabled or incomplete config never calls n8n", async () => {
  assert.equal(await sendTicketStatusEmail(change, shouldNotRun, {}, shouldNotRun), "disabled");
  assert.equal(await sendTicketStatusEmail(change, shouldNotRun, { N8N_STATUS_EMAIL_WEBHOOK_URL: config.N8N_STATUS_EMAIL_WEBHOOK_URL }, shouldNotRun), "failed");
});

test("webhook or lookup errors fail safely; no retry on ambiguous failure", async () => {
  let attempts = 0;
  const failed = await sendTicketStatusEmail(change, lookup, config, async () => {
    attempts++;
    throw new Error("timeout");
  });
  assert.equal(failed, "failed");
  assert.equal(attempts, 1);
  assert.equal(await sendTicketStatusEmail(change, lookup, config, async () => new Response("error", { status: 500 })), "failed");
  assert.equal(await sendTicketStatusEmail(change, lookup, config, async () => Response.json({ sent: false })), "failed");
  assert.equal(await sendTicketStatusEmail(change, lookup, config, async () => new Response("Workflow started")), "failed");
  assert.equal(await sendTicketStatusEmail(change, async () => { throw new Error("db offline"); }, config, shouldNotRun), "failed");
});

const workflow = JSON.parse(readFileSync(new URL("../n8n-workflows/WF07_high-priority-alert.json", import.meta.url), "utf8"));
const validateChange = new Function("$json", workflow.nodes.find((node) => node.name === "Validate Status Change").parameters.jsCode);
const composeEmail = new Function("$json", workflow.nodes.find((node) => node.name === "Compose Status Email").parameters.jsCode);
const compose = (input) => composeEmail(validateChange(input)[0].json);
const body = {
  event: "ticket.status_changed", ...change,
  changedAt: change.changedAt.toISOString(), recipientEmail: "reporter@example.com",
};

test("workflow composes correct Vietnamese messages and targets only the reporter", () => {
  const email = compose({ body })[0].json;
  assert.equal(email.to, body.recipientEmail);
  assert.match(email.text, /Đang mở/);
  assert.match(email.text, /Đang xử lý/);
  const resolved = compose({ body: { ...body, previousStatus: "In Progress", status: "Resolved" } })[0].json;
  assert.match(resolved.subject, /Sự cố đã được xử lý/);
  assert.match(resolved.text, /Đã xử lý/);
  const reopened = compose({ body: { ...body, previousStatus: "Resolved", status: "Open" } })[0].json;
  assert.match(reopened.text, /Trạng thái mới: Đang mở/);
});

test("workflow rejects unchanged, wrong event, invalid status or a recipient list", () => {
  for (const invalid of [
    { ...body, status: body.previousStatus },
    { ...body, event: "ticket.created" },
    { ...body, status: "Unknown" },
    { ...body, recipientEmail: "one@example.com,two@example.com" },
    { ...body, recipientEmail: "one@example.com\r\nBcc:two@example.com" },
  ]) {
    assert.throws(() => compose({ body: invalid }), /Invalid ticket status change/);
  }
});

test("workflow requires header authentication and confirms only after SMTP", () => {
  assert.equal(workflow.active, false);
  const statusWebhook = workflow.nodes.find((node) => node.name === "Status Change Webhook");
  assert.equal(statusWebhook.parameters.authentication, "headerAuth");
  assert.equal(statusWebhook.parameters.responseMode, "responseNode");
  const smtp = workflow.nodes.find((node) => node.type === "n8n-nodes-base.emailSend");
  assert.equal(smtp.parameters.toEmail, "={{ $json.to }}");
  assert.equal(smtp.parameters.emailFormat, "text");
  assert.equal(workflow.connections[smtp.name].main[0][0].node, "Confirm SMTP Acceptance");
});
