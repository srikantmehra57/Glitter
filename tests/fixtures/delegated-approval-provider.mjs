import { once } from 'node:events';
import { createServer } from 'node:http';

export const modelId = 'custom-1/claude-fixture';
export const approvalCases = [
  { choiceId: 'allow-once', file: 'allowed.txt' },
  { choiceId: 'deny', file: 'denied.txt' },
].map(({ choiceId, file }, index) => ({
  choiceId,
  file,
  description: `Write ${file}`,
  command: `printf checked > ${file}`,
  taskId: `task-${index}`,
  shellId: `bash-${index}`,
}));

function reply(block) {
  const delta = block.type === 'tool_use'
    ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
    : { type: 'text_delta', text: block.text };
  const start = block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
  return [
    { type: 'message_start', message: { usage: { input_tokens: 10 } } },
    { type: 'content_block_start', index: 0, content_block: start },
    { type: 'content_block_delta', index: 0, delta },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: block.type === 'tool_use' ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 3 } },
    { type: 'message_stop' },
  ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('');
}

export const handoffReply = 'The packaged CLI continued the thread.';
export const recoveryReply = 'The surviving thread keeps this message.';
const shellStateProbe = (file) => `printf '%s\\n' "$PWD" "\${VIRTUAL_ENV:-unset}" "\${GLITTER_FIXTURE_LOCAL_ONLY:-unset}" > ${file}`;
export const shellStateTurns = [
  {
    id: 'set-shell-state',
    prompt: 'Set the fixture shell state.',
    command: 'cd nested && export VIRTUAL_ENV="$PWD/venv" && export GLITTER_FIXTURE_LOCAL_ONLY=not-carried',
  },
  { id: 'read-shell-state', prompt: 'Check the shell state in the next turn.', command: shellStateProbe('carried.txt') },
  { id: 'read-reset-state', prompt: 'Check the shell state after reopening.', command: shellStateProbe('reset.txt') },
];
export const hookTurn = {
  id: 'hook-input-step',
  prompt: 'Create the input for the post-tool hook.',
  command: 'printf saved > hook-input.txt',
};

export async function startApprovalProvider({ lifecycle = false } = {}) {
  const replies = approvalCases.flatMap(({ description, command, file, taskId, shellId }) => [
    reply({ type: 'tool_use', id: taskId, name: 'task', input: { description, prompt: `Create ${file} using bash.` } }),
    reply({ type: 'tool_use', id: shellId, name: 'bash', input: { command } }),
    reply({ type: 'text', text: 'Child finished.' }),
    reply({ type: 'text', text: 'Parent finished.' }),
  ]);
  if (lifecycle) {
    replies.push(reply({ type: 'text', text: handoffReply }), reply({ type: 'text', text: recoveryReply }));
    for (const { id, command } of shellStateTurns) {
      replies.push(
        reply({ type: 'tool_use', id, name: 'bash', input: { command } }),
        reply({ type: 'text', text: 'Shell state fixture finished.' }),
      );
    }
    replies.push(
      reply({ type: 'tool_use', id: hookTurn.id, name: 'bash', input: { command: hookTurn.command } }),
      reply({ type: 'text', text: 'The hook fixture finished.' }),
    );
  }
  let chatCalls = 0;
  let hookRequest;
  const server = createServer(async (req, res) => {
    if (req.method === 'GET' && req.url.split('?')[0] === '/v1/models') {
      req.resume();
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-fixture' }] }));
    } else if (req.method === 'POST' && req.url === '/v1/messages' && chatCalls < replies.length) {
      const index = chatCalls++;
      if (lifecycle && index === replies.length - 1) {
        // Inspect only the follow-up request after the fixture hook. Keep even
        // this local test server bounded and never retain unrelated requests.
        req.setEncoding('utf8');
        let body = '';
        try {
          for await (const chunk of req) {
            body += chunk;
            if (body.length > 512 * 1024) throw new Error('Fixture request exceeded its limit.');
          }
          hookRequest = JSON.parse(body);
        } catch {
          res.writeHead(400).end();
          return;
        }
      } else {
        req.resume();
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.end(replies[index]);
    } else {
      req.resume();
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    providerKeys: { 'custom-1': {
      baseUrl: `http://127.0.0.1:${server.address().port}/v1`, wire: 'anthropic', name: 'Approval fixture',
    } },
    get chatCalls() { return chatCalls; },
    get hookRequest() { return hookRequest; },
    finished: () => chatCalls === replies.length,
    async close() {
      const stopped = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await stopped;
    },
  };
}
