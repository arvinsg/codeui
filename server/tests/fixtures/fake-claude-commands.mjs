#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const log = path.join(process.env.HOME, 'command-discovery.jsonl');
fs.appendFileSync(log, JSON.stringify({ args: process.argv.slice(2) }) + '\n');
createInterface({ input: process.stdin }).on('line', line => {
  const message = JSON.parse(line);
  fs.appendFileSync(log, line + '\n');
  if (message.type === 'control_request' && message.request?.subtype === 'initialize') {
    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: { commands: [{ name: 'docx', description: 'Word documents', argumentHint: '<file>' }, { name: 'plugin:review', description: 'Plugin skill', argumentHint: '' }], models: [], agents: [], account: {} } } }) + '\n');
  }
  if (message.type === 'user') process.exit(9);
});
