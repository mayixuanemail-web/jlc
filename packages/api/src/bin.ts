#!/usr/bin/env node
import { startServer } from './app.js';

interface ParsedArgs {
  port: number;
  host: string;
  webDistDir?: string;
}

function parseArgv(argv: string[]): ParsedArgs {
  const parsed: ParsedArgs = { port: 4173, host: '0.0.0.0' };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!;
    if (token === '--port') {
      const value = argv[++i];
      if (value === undefined || !/^\d+$/.test(value)) {
        throw new Error('--port requires a non-negative integer');
      }
      parsed.port = Number(value);
    } else if (token === '--host') {
      const value = argv[++i];
      if (value === undefined || value.trim().length === 0) {
        throw new Error('--host requires a non-empty string');
      }
      parsed.host = value;
    } else if (token === '--web-dist') {
      const value = argv[++i];
      if (value === undefined || value.trim().length === 0) {
        throw new Error('--web-dist requires a non-empty path');
      }
      parsed.webDistDir = value;
    } else if (token === '-h' || token === '--help') {
      process.stdout.write(
        'jlc-api - JLC hardware wish workflow HTTP API server\n\n' +
          'Usage: jlc-api [--port <port>] [--host <host>] [--web-dist <dir>]\n' +
          '  --port      TCP port (default 4173)\n' +
          '  --host      Bind address (default 0.0.0.0)\n' +
          '  --web-dist  Serve the built SPA from this directory (single port)\n',
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option: ${token}`);
    }
  }
  return parsed;
}

const parsed = parseArgv(process.argv.slice(2));
const api = await startServer(parsed.port, parsed.host, {
  ...(parsed.webDistDir !== undefined ? { webDistDir: parsed.webDistDir } : {}),
});

const shutdown = async (): Promise<void> => {
  await api.close();
  process.exit(0);
};
process.on('SIGINT', () => void shutdown());
process.on('SIGTERM', () => void shutdown());

process.stdout.write(
  `jlc-api listening on http://${parsed.host}:${parsed.port}\n`,
);
