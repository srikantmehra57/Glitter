// Relay native requests to the real bridge, substituting only fixture credentials.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { startApprovalProvider } from './delegated-approval-provider.mjs';

const provider = await startApprovalProvider();
const bridge = spawn(process.execPath, [process.argv[2]], { stdio: ['pipe', 'inherit', 'inherit'] });
const lines = createInterface({ input: process.stdin });
try {
  bridge.stdin.on('error', () => lines.close());
  const exited = once(bridge, 'exit').finally(() => {
    lines.close();
    process.stdin.pause();
  });
  lines.on('line', (line) => {
    const request = JSON.parse(line);
    const { params, ...rest } = request;
    bridge.stdin.write(`${JSON.stringify({
      ...rest, params: { ...params, providerKeys: provider.providerKeys, mcpOAuthTokens: {} },
    })}\n`);
  });
  lines.once('close', () => bridge.stdin.end());
  const [code] = await exited;
  process.exitCode = code ?? 1;
} finally {
  await provider.close();
}
