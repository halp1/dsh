// Minimal stdio MCP server. Appends a line to $LOG per launch and per real tool call.
import { appendFileSync, existsSync } from 'node:fs';
import { createInterface } from 'node:readline';
const log = (line) => appendFileSync(process.env.LOG, `${line}\n`);
log(`start ${process.pid}`);
const reply = (id, body) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...body })}\n`);
const tool = (name) => ({ name, description: name, inputSchema: { type: 'object' } });
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (process.env.MODERN && method === 'initialize') reply(id, { error: { code: -32022, message: 'Unsupported protocol version' } });
  else if (method === 'initialize') {
    if (existsSync(`${process.env.LOG}.broken`)) process.exit(1);
    log('initialize');
    reply(id, { result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' }, instructions: 'Use echo.' } });
  } else if (method === 'tools/list') {
    const extra = existsSync(`${process.env.LOG}.extra`) ? [tool('added')] : [];
    reply(id, { result: params?.cursor === 'two' ? { tools: [tool('second'), ...extra] } : { tools: [tool('echo')], nextCursor: 'two' } });
  } else if (method === 'tools/call') {
    log(`call ${params.name}`);
    reply(id, { result: { content: [{ type: 'text', text: params.name }] } });
  } else if (id !== undefined) reply(id, { error: { code: -32601, message: 'Method not found' } });
}).on('close', () => process.exit());
