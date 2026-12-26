import { readFile, writeFile } from 'node:fs/promises';

const dir = new URL('../n8n-workflows/', import.meta.url);
const files = [
  'WF01_ticket-intake.json',
  'WF02_ticket-classification.json',
  'WF03_priority-assessment.json',
];

for (const file of files) {
  const url = new URL(file, dir);
  const workflow = JSON.parse(await readFile(url, 'utf8'));
  if (workflow.nodes.length === 12) continue;
  function combine(names) {
    const index = workflow.nodes.findIndex(node => node.name === names[0]);
    const group = workflow.nodes.slice(index, index + names.length);
    if (index < 0 || group.some((node, i) => node.name !== names[i] || !node.parameters.jsCode)) {
      throw new Error('Unexpected node sequence: ' + names.join(', '));
    }
    const code = group.map(node => node.parameters.jsCode);
    group[0].parameters.jsCode = code.map((body, i) =>
      'const step' + i + ' = (($json) => {\n' + body + '\n})(data);\ndata = step' + i + '[0].json;'
    ).join('\n');
    group[0].parameters.jsCode = 'let data = $json;\n' + group[0].parameters.jsCode + '\nreturn [{ json: data }];';
    workflow.nodes.splice(index + 1, names.length - 1);
  }
  if (file.startsWith('WF01')) {
    combine(['Normalize Ticket Metadata', 'Generate Ticket Identifier']);
  }
  if (file.startsWith('WF03')) {
    combine(['Detect Security or Data Risk', 'Detect Service Outage']);
  }
  if (file.startsWith('WF02')) {
    combine(['Normalize Input', 'Validate Required Fields', 'Normalize Ticket Metadata']);
    combine(['Match Network Signals', 'Match Hardware Signals']);
  }
  rebuild(workflow);
  if (workflow.nodes.length !== 12) throw new Error(file + ' has unexpected node count');
  await writeFile(url, JSON.stringify(workflow, null, 2) + '\n');
}

function rebuild(workflow) {
  workflow.connections = {};
  workflow.nodes.forEach((node, index) => {
    node.position = [index * 240, 0];
    if (index + 1 < workflow.nodes.length) {
      workflow.connections[node.name] = { main: [[{ node: workflow.nodes[index + 1].name, type: 'main', index: 0 }]] };
    }
  });
}
