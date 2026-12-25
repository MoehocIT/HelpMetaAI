// Regenerate only WF07, WF08, WF09; WF01–WF06 are not touched.
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const outDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../n8n-workflows");
const baseUrl = "http://localhost:5678/webhook/";
function uid(key) {
  const hex = createHash("sha256").update("HelpMetaAI/2026/" + key).digest("hex");
  return hex.slice(0,8) + "-" + hex.slice(8,12) + "-4" + hex.slice(13,16) + "-8" + hex.slice(17,20) + "-" + hex.slice(20,32);
}
const webhookIds = {
  "high-priority-alert": ["264a48da-7cc9-44c4-92d0-46d144a4f359","94aeafbf-460b-47e3-97eb-de4250279456"],
  "sla-monitoring": ["42a1e96e-d770-4806-a380-fb6ff5c2b5b9","285729cc-2f0e-4bd4-9319-d4d0a995ca5b"],
  "audit-log": ["b2d04e12-20ac-4167-a710-8d3af9cfba20","9734a5ee-9916-48fa-8b64-161b239f0481"],
  "ticket-status-email": ["614df112-07a0-4d64-8091-3c07ffba4f4d","be087356-5ea5-46df-91b4-efaeb3bbaa66"],
};
const normalize = `const source = $json.body && typeof $json.body === 'object' && !Array.isArray($json.body) ? $json.body : $json;
const { body: _body, headers: _headers, params: _params, query: _query, webhookUrl: _url, executionMode: _mode, ...ticket } = source;
return [{ json: ticket }];`;
const validate = `const t = $json;
if (typeof t.ticketId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(t.ticketId)) throw new Error('Invalid ticket ID');
if (!['Open','In Progress','Resolved','Closed'].includes(t.status)) throw new Error('Invalid ticket status');
if (!['Critical','High','Medium','Low'].includes(t.priority)) throw new Error('Invalid ticket priority');
const workflowTrace = Array.isArray(t.workflowTrace) ? t.workflowTrace.filter(x => typeof x === 'string' && /^WF0[1-9]$/.test(x)) : [];
return [{ json: { ...t, workflowTrace: [...new Set(workflowTrace)] } }];`;
const normalizeAndValidate = normalize.replace('return [{ json: ticket }];', validate.replace('const t = $json;', 'const t = ticket;'));
const appendTrace = (id) => `return [{ json: { ...$json, workflowTrace: [...new Set([...($json.workflowTrace ?? []), '${id}'])] } }];`;

function workflow(id, title, file) {
  const nodes = [], connections = {};
  function add(name, type, typeVersion, parameters, x, y = 0, extra = {}) {
    nodes.push({ parameters, id: uid(id + "/" + name), name, type: "n8n-nodes-base." + type, typeVersion, position: [x, y], ...extra });
    return name;
  }
  function hook(name, slug, x, y = 0, authenticated = false) {
    const [nodeId, webhookId] = webhookIds[slug];
    return add(name, "webhook", 2, { httpMethod: "POST", path: slug, ...(authenticated ? { authentication: "headerAuth" } : {}), responseMode: "responseNode", options: {} }, x, y, { id: nodeId, webhookId });
  }
  const code = (name, jsCode, x, y = 0) => add(name, "code", 2, { jsCode }, x, y);
  function next(slug, x) {
    return add("Call Next Workflow", "httpRequest", 4.2, { method: "POST", url: baseUrl + slug, sendBody: true, contentType: "raw", rawContentType: "application/json", body: "={{ JSON.stringify($json) }}", options: { timeout: 30000 } }, x);
  }
  const respond = (name, x, y = 0) => add(name, "respondToWebhook", 1.1, { respondWith: "json", responseBody: "={{ $json }}", options: { responseCode: 200 } }, x, y);
  function chain(...names) {
    for (let i = 0; i < names.length - 1; i++) connections[names[i]] = { main: [[{ node: names[i + 1], type: "main", index: 0 }]] };
  }
  async function save() {
    if (nodes.length !== 12) throw new Error(id + " must have exactly 12 nodes");
    await writeFile(path.join(outDir, file), JSON.stringify({
      name: id + " - " + title, nodes, connections, active: false,
      settings: { executionOrder: "v1", saveManualExecutions: false, saveDataSuccessExecution: "none", saveDataErrorExecution: "none" },
      versionId: uid(id + "/version"), meta: { templateCredsSetupCompleted: false }, tags: [{ name: "HelpDeskAI" }],
    }, null, 2) + "\n", "utf8");
  }
  return { id, add, hook, code, next, respond, chain, save };
}

await mkdir(outDir, { recursive: true });

// The two independent webhook paths must NOT be connected.
// The backwards-compatible intake path has no SMTP access.
// Only the authenticated status-change path may send reporter emails.
const wf7 = workflow("WF07", "High Priority Alert & Status Email", "WF07_high-priority-alert.json");
wf7.chain(
  wf7.hook("Webhook", "high-priority-alert", 0),
  wf7.code("Normalize and Validate Ticket", normalizeAndValidate, 240),
  wf7.code("Evaluate Priority and Escalation", `const active = !['Resolved','Closed'].includes($json.status);
const highPriority = active && ['Critical','High'].includes($json.priority);
const severity = $json.priority === 'Critical' ? 'critical' : $json.priority === 'High' ? 'high' : $json.priority === 'Medium' ? 'normal' : 'low';
const team = typeof $json.assignedTeam === 'string' && $json.assignedTeam.trim() ? $json.assignedTeam : 'IT Support';
return [{ json: { ...$json, highPriority, alertSeverity: severity, alertRecipients: highPriority ? [team, 'IT on-call', 'Support lead'] : [] } }];`, 480),
  wf7.code("Build Alert and Record Trace", `const required = $json.highPriority === true;
const message = required ? 'Ticket ' + $json.ticketId + ' | ' + $json.priority + ' | ' + String($json.title ?? '') : 'No escalation required';
return [{ json: { ...$json, alert: { required, sent: false, severity: $json.alertSeverity, recipients: $json.alertRecipients, message, deliveryMode: required ? 'prepared' : 'not_required', evaluatedAt: new Date().toISOString() }, workflowTrace: [...new Set([...$json.workflowTrace, 'WF07'])] } }];`, 720),
  wf7.next("sla-monitoring", 960),
  wf7.respond("Respond to Intake", 1200),
);
wf7.chain(
  wf7.hook("Status Change Webhook", "ticket-status-email", 0, 340, true),
  wf7.code("Validate Status Change", `const change = $json.body;
const validStatus = x => typeof x === 'string' && ['Open','In Progress','Resolved'].includes(x);
const emailPattern = /^[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}$/i;
if (!change || change.event !== 'ticket.status_changed'
  || typeof change.ticketId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(change.ticketId)
  || typeof change.title !== 'string' || !change.title.trim() || change.title.length > 200
  || !validStatus(change.previousStatus) || !validStatus(change.status) || change.previousStatus === change.status
  || typeof change.recipientEmail !== 'string' || change.recipientEmail.length > 254 || !emailPattern.test(change.recipientEmail)
  || typeof change.changedAt !== 'string' || !Number.isFinite(Date.parse(change.changedAt))) {
  throw new Error('Invalid ticket status change');
}
// Whitelist fields; discard transport headers, auth token and unrelated ticket data.
return [{ json: { ticketId: change.ticketId, title: change.title, previousStatus: change.previousStatus, status: change.status, changedAt: change.changedAt, recipientEmail: change.recipientEmail } }];`, 240, 340),
  wf7.code("Compose Status Email", `const change = $json;
const labels = { Open: 'Đang mở', 'In Progress': 'Đang xử lý', Resolved: 'Đã xử lý' };
const resolved = change.status === 'Resolved';
const reopened = change.previousStatus === 'Resolved' && change.status !== 'Resolved';
const time = new Date(change.changedAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh', dateStyle: 'short', timeStyle: 'medium' });
const subject = '[HelpMateAI] ' + (resolved ? 'Sự cố đã được xử lý: ' : reopened ? 'Sự cố được mở lại: ' : 'Cập nhật trạng thái sự cố: ') + change.ticketId;
const text = [
  'Xin chào,', '',
  resolved ? 'Đội IT đã cập nhật sự cố bạn báo cáo sang trạng thái Đã xử lý.' : reopened ? 'Sự cố bạn báo cáo đã được mở lại.' : 'Trạng thái sự cố bạn báo cáo vừa được cập nhật.',
  '', 'Mã ticket: ' + change.ticketId, 'Tiêu đề: ' + change.title,
  'Trạng thái trước: ' + labels[change.previousStatus], 'Trạng thái mới: ' + labels[change.status],
  'Thời gian cập nhật: ' + time, '',
  resolved ? 'Vui lòng kiểm tra lại. Nếu sự cố vẫn tiếp diễn, hãy liên hệ bộ phận hỗ trợ IT và cung cấp mã ticket trên.' : 'Bạn có thể đăng nhập HelpMateAI để theo dõi tiến độ xử lý.',
  '', 'Trân trọng,', 'Đội hỗ trợ IT - HelpMateAI', '(Email tự động.)',
].join('\\n');
return [{ json: { to: change.recipientEmail, subject, text } }];`, 480, 340),
  wf7.add("Send Email to Reporter", "emailSend", 2.1, {
    resource: "email", operation: "send", fromEmail: "HelpMateAI <sender@example.com>", toEmail: "={{ $json.to }}",
    subject: "={{ $json.subject }}", emailFormat: "text", text: "={{ $json.text }}", options: { appendAttribution: false },
  }, 720, 340),
  wf7.code("Confirm SMTP Acceptance", `const accepted = Array.isArray($json.accepted) && $json.accepted.length === 1;
return [{ json: { sent: accepted } }];`, 960, 340),
  wf7.respond("Respond to Status Email", 1200, 340),
);
await wf7.save();

// SLA is evaluated on webhook invocation; no periodic claims without a scheduler.
const wf8 = workflow("WF08", "SLA Monitoring", "WF08_sla-monitoring.json");
wf8.chain(
  wf8.hook("Webhook", "sla-monitoring", 0),
  wf8.code("Normalize Input", normalize, 240),
  wf8.code("Validate Ticket Context", validate, 480),
  wf8.code("Set SLA Target", `const targets = { Critical: 1, High: 4, Medium: 24, Low: 72 };
return [{ json: { ...$json, slaTargetHours: targets[$json.priority] } }];`, 720),
  wf8.code("Parse Creation Time", `const raw = $json.createdAt;
const parsed = typeof raw === 'string' ? Date.parse(raw) : NaN;
return [{ json: { ...$json, slaCreatedAt: Number.isFinite(parsed) ? new Date(parsed).toISOString() : null } }];`, 960),
  wf8.code("Resolve SLA Deadline", `const stored = typeof $json.slaDueAt === 'string' ? Date.parse($json.slaDueAt) : NaN;
const fallback = $json.slaCreatedAt ? Date.parse($json.slaCreatedAt) + $json.slaTargetHours * 3600000 : NaN;
const due = Number.isFinite(stored) ? stored : fallback;
const deadlineSource = Number.isFinite(stored) ? 'persisted' : Number.isFinite(fallback) ? 'calculated' : 'unavailable';
return [{ json: { ...$json, slaDueAt: Number.isFinite(due) ? new Date(due).toISOString() : null, deadlineSource } }];`, 1200),
  wf8.code("Calculate SLA Time", `const now = Date.now();
const elapsed = $json.slaCreatedAt ? Math.max(0, (now - Date.parse($json.slaCreatedAt)) / 3600000) : null;
const remaining = $json.slaDueAt ? (Date.parse($json.slaDueAt) - now) / 60000 : null;
return [{ json: { ...$json, slaElapsedHours: elapsed === null ? null : Number(elapsed.toFixed(2)), remainingMinutes: remaining, slaCheckedAt: new Date(now).toISOString() } }];`, 1440),
  wf8.code("Evaluate SLA State", `const closed = ['Resolved','Closed'].includes($json.status);
const remaining = $json.remainingMinutes;
const state = closed ? 'resolved' : remaining === null ? 'unknown' : remaining < 0 ? 'breached' : remaining <= 60 ? 'due_soon' : 'on_track';
return [{ json: { ...$json, slaState: state } }];`, 1680),
  wf8.code("Build SLA Result", `const { slaState: state, slaTargetHours: targetHours, slaCreatedAt: createdAt, slaDueAt: dueAt, deadlineSource, slaElapsedHours: elapsedHours, remainingMinutes, slaCheckedAt: checkedAt } = $json;
return [{ json: { ...$json, sla: { targetHours, createdAt, dueAt, deadlineSource, elapsedHours, remainingMinutes: remainingMinutes === null ? null : Math.round(remainingMinutes), state, breached: state === 'breached', dueSoon: state === 'due_soon', checkedAt, monitoringMode: 'on_webhook' } } }];`, 1920),
  wf8.code("Append Workflow Trace", appendTrace("WF08"), 2160),
  wf8.next("audit-log", 2400),
  wf8.respond("Respond to Webhook", 2640),
);
await wf8.save();

// Audit is a real MongoDB write, not just a response containing a fabricated log.
const wf9 = workflow("WF09", "Audit Log", "WF09_audit-log.json");
wf9.chain(
  wf9.hook("Webhook", "audit-log", 0),
  wf9.code("Normalize Input", normalize, 240),
  wf9.code("Validate Ticket Context", validate, 480),
  wf9.code("Set Audit Event and Timestamp", `return [{ json: { ...$json, auditEventType: 'ticket.processed', auditTimestamp: new Date().toISOString() } }];`, 720),
  wf9.code("Capture Ticket Identity", `const allowedCategories = ['Security','Account & Access','Network','Hardware','Software','Other'];
return [{ json: { ...$json, auditTicket: { ticketId: $json.ticketId, status: $json.status, category: allowedCategories.includes($json.category) ? $json.category : 'Other', priority: $json.priority } } }];`, 960),
  wf9.code("Append Workflow Trace", appendTrace("WF09"), 1200),
  wf9.code("Summarize Alert and SLA", `const sourceAlert = $json.alert ?? {};
const sourceSla = $json.sla ?? {};
const severity = ['critical','high','normal','low'].includes(sourceAlert.severity) ? sourceAlert.severity : 'unknown';
const state = ['resolved','unknown','breached','due_soon','on_track'].includes(sourceSla.state) ? sourceSla.state : 'unknown';
const dueAt = typeof sourceSla.dueAt === 'string' && Number.isFinite(Date.parse(sourceSla.dueAt)) ? new Date(sourceSla.dueAt).toISOString() : null;
return [{ json: { ...$json, auditAlert: { required: sourceAlert.required === true, sent: sourceAlert.sent === true, severity }, auditSla: { state, dueAt, breached: state === 'breached', dueSoon: state === 'due_soon' } } }];`, 1440),
  wf9.code("Build Safe Audit Record", `const { auditTicket: ticket, auditEventType: event, auditTimestamp: processedAt, workflowTrace, auditAlert: alert, auditSla: sla } = $json;
// Allowlist only: no title, description, email, headers, AI response, OTP or secrets.
return [{ json: { ticketId: ticket.ticketId, status: ticket.status, category: ticket.category, priority: ticket.priority, event, processedAt, workflowTrace, alert, sla } }];`, 1680),
  wf9.add("Save Audit to MongoDB", "mongoDb", 1.1, {
    operation: "insert", collection: "ticket_audit", fields: "ticketId,status,category,priority,event,processedAt,workflowTrace,alert,sla", options: { useDotNotation: false },
  }, 1920),
  wf9.code("Verify Audit Write", `const auditId = $json.id ?? $json._id;
if (!auditId || $json.error) throw new Error('MongoDB audit was not confirmed');
return [{ json: { ...$json, auditId: String(auditId), auditSaved: true } }];`, 2160),
  wf9.code("Build Result Envelope", `const source = $('Summarize Alert and SLA').first().json;
const { headers: _headers, body: _body, params: _params, query: _query, ..._unused } = source;
const result = {
  ticketId: $json.ticketId, title: source.title, status: $json.status, category: $json.category, priority: $json.priority,
  assignedTeam: source.assignedTeam, assignedTo: source.assignedTo, assignmentQueue: source.assignmentQueue,
  deduplication: source.deduplication, suggestedResponse: source.suggestedResponse,
  alert: source.alert, sla: source.sla, workflowTrace: $json.workflowTrace,
  auditLog: { id: $json.auditId, event: $json.event, ticketId: $json.ticketId, processedAt: $json.processedAt, status: $json.status, workflowTrace: $json.workflowTrace, saved: true },
  processingComplete: true, workflowResult: { workflow: 'WF09 - Audit Log', ticketId: $json.ticketId, processedAt: $json.processedAt, success: true },
};
return [{ json: result }];`, 2400),
  wf9.respond("Respond to Webhook", 2640),
);
await wf9.save();

console.log("WF07, WF08, WF09: generated exactly 12 nodes each; WF01–WF06 unchanged.");
