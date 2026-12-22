#!/usr/bin/env node
// A stdio MCP server for the launcher tests. Args: a log it appends `start` to, a JSON file with its tools, and a file
// whose presence makes it answer `initialize` only after a minute. A `tools/call` of `crash` exits at once.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [log, toolsFile, slowFile] = process.argv.slice(2);
appendFileSync(log, 'start\n');
const slow = slowFile !== undefined && existsSync(slowFile);
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.id === undefined) return;
  const reply = (body) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, ...body })}\n`);
  if (message.method === 'initialize') {
    const answer = () =>
      reply({
        result: {
          protocolVersion: '2025-06-18',
          capabilities: { tools: {} },
          serverInfo: { name: 'fake', version: '1' },
        },
      });
    if (slow) setTimeout(answer, 60_000).unref();
    else answer();
  } else if (message.method === 'tools/list') {
    reply({ result: { tools: JSON.parse(readFileSync(toolsFile, 'utf8')) } });
  } else if (message.method === 'tools/call') {
    if (message.params.name === 'crash') process.exit(3);
    reply({ result: { content: [{ type: 'text', text: `called ${message.params.name}` }] } });
  } else reply({ error: { code: -32601, message: 'unknown method' } });
});
