#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { WorkflowManager } from '@jlc/workflow';
import { createJlcWishMcpServer } from './server.js';

async function main(): Promise<void> {
  const workflowManager = new WorkflowManager();
  const server = createJlcWishMcpServer({ workflowManager });
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // Idempotent graceful cleanup: disposes the warm headless bridge session and
  // closes the SQLite-backed parametric DB deterministically on SIGINT, SIGTERM,
  // server close, or transport close. Never writes to stdout.
  let cleanupDone = false;
  const cleanup = async (): Promise<void> => {
    if (cleanupDone) {
      return;
    }
    cleanupDone = true;
    await workflowManager.dispose();
  };
  const onSignal = (): void => {
    void cleanup().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  server.server.onclose = () => {
    void cleanup();
  };
  transport.onclose = () => {
    void cleanup();
  };
}

main().catch((err: unknown) => {
  process.stderr.write(
    `jlc-wish-mcp fatal error: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`,
  );
  process.exitCode = 1;
});
