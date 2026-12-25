import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const load = name => JSON.parse(readFileSync(new URL("../n8n-workflows/" + name + ".json", import.meta.url), "utf8"));
const w7 = load("WF07_high-priority-alert");
const w8 = load("WF08_sla-monitoring");
const w9 = load("WF09_audit-log");
const get = (w, name) => w.nodes.find(n => n.name === name);
function successors(w, name) {
  return (w.connections[name]?.main ?? []).flat().map(edge => edge.node);
}
function reachable(w, start) {
  const seen = new Set(), queue = [start];
  while (queue.length) {
    const name = queue.shift();
    if (!seen.has(name)) { seen.add(name); queue.push(...successors(w, name)); }
  }
  return seen;
}
function runCode(w, name, input, lookup = {}) {
  return new Function("$json", "$", get(w, name).parameters.jsCode)(input, node => ({ first: () => ({ json: lookup[node] }) }))[0].json;
}
function runLinear(w, start, input, mock = {}) {
  const memory = {};
  const route = [...reachable(w, start)];
  let data = input;
  for (const name of route) {
    const node = get(w, name);
    if (node.type.endsWith(".code")) data = runCode(w, name, data, memory);
    else if (mock[name]) data = mock[name](data);
    memory[name] = data;
  }
  return { data, memory };
}
const now = Date.now();
const ticket = {
  ticketId: "TCK-demo", title: "Không kết nối Wi-Fi", description: "mô tả thử",
  category: "Network", priority: "High", status: "Open", assignedTeam: "Network Support",
  createdAt: new Date(now - 60 * 60000).toISOString(),
  slaDueAt: new Date(now + 120 * 60000).toISOString(),
  workflowTrace: ["WF01","WF02","WF03","WF04","WF05","WF06"],
};

test("each redesigned workflow has exactly 12 reachable nodes and valid connections", () => {
  for (const w of [w7,w8,w9]) {
    assert.equal(w.nodes.length, 12);
    assert.equal(new Set(w.nodes.map(n => n.id)).size, 12);
    assert.equal(new Set(w.nodes.map(n => n.name)).size, 12);
    const hooks = w.nodes.filter(n => n.type.endsWith(".webhook"));
    const all = new Set(hooks.flatMap(h => [...reachable(w, h.name)]));
    assert.equal(all.size, 12);
    assert.ok([...all].every(name => get(w, name)));
    assert.equal(w.active, false);
    for (const h of hooks) assert.equal(h.parameters.responseMode, "responseNode");
  }
});

test("old chain URLs remain compatible and only authenticated status hook reaches SMTP", () => {
  assert.equal(get(w7, "Webhook").parameters.path, "high-priority-alert");
  assert.equal(get(w7, "Call Next Workflow").parameters.url, "http://localhost:5678/webhook/sla-monitoring");
  assert.equal(get(w8, "Webhook").parameters.path, "sla-monitoring");
  assert.equal(get(w8, "Call Next Workflow").parameters.url, "http://localhost:5678/webhook/audit-log");
  assert.equal(get(w9, "Webhook").parameters.path, "audit-log");
  const intake = reachable(w7, "Webhook"), email = reachable(w7, "Status Change Webhook");
  assert.equal(intake.size, 6); assert.equal(email.size, 6);
  assert.ok([...intake].every(n => !email.has(n)));
  assert.equal(get(w7, "Status Change Webhook").parameters.path, "ticket-status-email");
  assert.equal(get(w7, "Status Change Webhook").parameters.authentication, "headerAuth");
  assert.ok(email.has("Send Email to Reporter")); assert.ok(!intake.has("Send Email to Reporter"));
});

test("intake extracts wrapped ticket and marks High/Critical but not low/resolved for escalation", () => {
  for (const [priority,status,required,severity] of [
    ["Critical","Open",true,"critical"], ["High","In Progress",true,"high"],
    ["Low","Open",false,"low"], ["High","Resolved",false,"high"],
  ]) {
    const { data } = runLinear(w7,"Webhook",{ body: { ...ticket, priority,status,headers:{authorization:"test"} } });
    assert.equal(data.alert.required,required);
    assert.equal(data.alert.severity,severity);
    assert.equal(data.alert.sent,false);
    assert.equal(data.workflowTrace.at(-1),"WF07");
    assert.ok(!Object.hasOwn(data,"headers"));
  }
});

test("SLA honors persisted due date and recognizes on track, imminent, overdue, resolved and unknown", () => {
  const first = runLinear(w7,"Webhook",{body:ticket}).data;
  for (const [mins,status,expected] of [[120,"Open","on_track"],[30,"In Progress","due_soon"],[-5,"Open","breached"],[-5,"Resolved","resolved"]]) {
    const { data } = runLinear(w8,"Webhook",{body:{...first,status,slaDueAt:new Date(now+mins*60000).toISOString()}});
    assert.equal(data.sla.state,expected);
    assert.equal(data.sla.breached,expected==="breached");
    assert.equal(data.sla.deadlineSource,"persisted");
    assert.equal(data.workflowTrace.at(-1),"WF08");
  }
  const missing = runLinear(w8,"Webhook",{ body:{...first,createdAt:undefined,slaDueAt:undefined} }).data;
  assert.equal(missing.sla.state,"unknown");
  assert.equal(missing.sla.dueAt,null);
});

test("SLA derives deadline from real creation time for all four targets if no stored due date", () => {
  for (const [priority,hours] of [["Critical",1],["High",4],["Medium",24],["Low",72]]) {
    const {data} = runLinear(w8,"Webhook",{body:{...ticket,priority,slaDueAt:undefined}});
    assert.equal(data.sla.targetHours,hours);
    assert.equal(data.sla.deadlineSource,"calculated");
    assert.equal(Date.parse(data.sla.dueAt)-Date.parse(ticket.createdAt),hours*3600000);
  }
});

test("audit saves only allowlisted metadata to MongoDB and responds after a confirmed inserted ID", () => {
  const first = runLinear(w7,"Webhook",{body:ticket}).data;
  const second = runLinear(w8,"Webhook",{body:first}).data;
  let inserted;
  const {data} = runLinear(w9,"Webhook",{body:{...second, password:"fake-secret", recipientEmail:"test@example.com", token:"fake-token"}},{
    "Save Audit to MongoDB": record => { inserted = record; return { ...record, id:"1234567890abcdef12345678" }; },
  });
  assert.deepEqual(Object.keys(inserted).sort(),["ticketId","status","category","priority","event","processedAt","workflowTrace","alert","sla"].sort());
  assert.equal(get(w9,"Save Audit to MongoDB").parameters.operation,"insert");
  assert.equal(get(w9,"Save Audit to MongoDB").parameters.collection,"ticket_audit");
  assert.equal(data.auditLog.saved,true);
  assert.equal(data.processingComplete,true);
  assert.deepEqual(data.workflowTrace,["WF01","WF02","WF03","WF04","WF05","WF06","WF07","WF08","WF09"]);
  assert.throws(()=>runLinear(w9,"Webhook",{body:second},{"Save Audit to MongoDB":record=>record}),/not confirmed/);
});

test("status email responds only on actual SMTP acceptance; negative result remains false", () => {
  const request={body:{event:"ticket.status_changed",ticketId:ticket.ticketId,title:ticket.title,previousStatus:"In Progress",status:"Resolved",changedAt:new Date(now).toISOString(),recipientEmail:"reporter@example.com"}};
  const accepted=runLinear(w7,"Status Change Webhook",request,{"Send Email to Reporter":msg=>{
    assert.equal(msg.to,"reporter@example.com");assert.match(msg.subject,/Sự cố đã được xử lý/);return {accepted:[msg.to]};
  }}).data;
  assert.deepEqual(accepted,{sent:true});
  const rejected=runLinear(w7,"Status Change Webhook",request,{"Send Email to Reporter":()=>({accepted:[]})}).data;
  assert.deepEqual(rejected,{sent:false});
});

test("workflow generator preserves status-email response and does not log execution data by default", () => {
  for (const w of [w7,w8,w9]) {
    assert.equal(w.settings.saveDataSuccessExecution,"none");
    assert.equal(w.settings.saveDataErrorExecution,"none");
    assert.equal(w.settings.saveManualExecutions,false);
  }
});
