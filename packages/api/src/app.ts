import { createServer as createHttpServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { WorkflowManager } from '@jlc/workflow';
import { createRouteHandlers, type RouteContext, type RouteHandler } from './routes.js';
import { JobRegistry } from './jobs.js';
import { ProjectRegistry } from './routes.js';
import { toHttpError, type ApiErrorEnvelope } from './errors.js';
import type { Job } from './jobs.js';

export interface ApiServerDeps {
  manager?: WorkflowManager;
  webDistDir?: string;
}

export interface ApiServer {
  server: Server;
  registry: JobRegistry;
  projects: ProjectRegistry;
  close(): Promise<void>;
}

const API_PREFIX = '/api/';

interface RouteEntry {
  method: string;
  segments: string[];
  handler: RouteHandler;
}

function compileRoutes(): Map<string, RouteEntry> {
  const handlers = createRouteHandlers();
  const table = new Map<string, RouteEntry>();
  for (const [key, handler] of Object.entries(handlers)) {
    const parts = key.split(' ');
    const method = parts[0]!;
    const path = parts[1]!;
    table.set(`${method} ${path}`, {
      method,
      segments: path.split('/').filter((s) => s.length > 0),
      handler,
    });
  }
  return table;
}

let ROUTE_TABLE: Map<string, RouteEntry> | undefined;

function routeTable(): Map<string, RouteEntry> {
  ROUTE_TABLE ??= compileRoutes();
  return ROUTE_TABLE;
}

function matchRoute(
  table: Map<string, RouteEntry>,
  method: string,
  pathname: string,
): { entry: RouteEntry; params: Record<string, string> } | undefined {
  const segments = pathname.split('/').filter((s) => s.length > 0);
  for (const entry of table.values()) {
    if (entry.method !== method || entry.segments.length !== segments.length) {
      continue;
    }
    const params: Record<string, string> = {};
    let matched = true;
    for (let i = 0; i < segments.length; i++) {
      const pattern = entry.segments[i]!;
      const actual = segments[i]!;
      if (pattern.startsWith(':')) {
        params[pattern.slice(1)] = decodeURIComponent(actual);
      } else if (pattern !== actual) {
        matched = false;
        break;
      }
    }
    if (matched) {
      return { entry, params };
    }
  }
  return undefined;
}

function readJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolvePromise, rejectPromise) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (raw.trim().length === 0) {
        resolvePromise(null);
        return;
      }
      try {
        resolvePromise(JSON.parse(raw));
      } catch (err) {
        rejectPromise(err);
      }
    });
    req.on('error', rejectPromise);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function sendError(res: ServerResponse, httpError: { status: number; envelope: ApiErrorEnvelope }): void {
  sendJson(res, httpError.status, httpError.envelope);
}

function notFound(res: ServerResponse, message: string): void {
  sendError(res, {
    status: 404,
    envelope: { ok: false, error: { code: 'INVALID_USAGE', message } },
  });
}

function streamArtifact(res: ServerResponse, stream: { path: string; contentType: string; fileName: string }): void {
  const bytes = readFileSync(stream.path);
  res.writeHead(200, {
    'Content-Type': stream.contentType,
    'Content-Length': bytes.byteLength,
    'Content-Disposition': `attachment; filename="${stream.fileName}"`,
  });
  res.end(bytes);
}

async function serveStaticFile(
  webDistDir: string,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const urlPath = req.url ?? '/';
  const relative = urlPath.split('?')[0]!.replace(/^\/+/, '');
  const candidates = [
    join(webDistDir, relative),
    join(webDistDir, relative, 'index.html'),
    join(webDistDir, 'index.html'),
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate) || !statSync(candidate).isFile()) {
      continue;
    }
    const filePath = resolve(candidate);
    if (!filePath.startsWith(`${resolve(webDistDir)}${sep}`)) {
      res.writeHead(403);
      res.end();
      return;
    }
    const ext = filePath.slice(filePath.lastIndexOf('.'));
    const contentType =
      {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.json': 'application/json; charset=utf-8',
        '.map': 'application/json; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.ico': 'image/x-icon',
      }[ext] ?? 'application/octet-stream';
    const bytes = readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': bytes.byteLength });
    res.end(bytes);
    return;
  }
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not found');
}

/** Serve buffered events then keep the stream open until the job is terminal. */
async function handleSse(
  ctx: RouteContext,
  url: URL,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const parts = url.pathname.split('/').filter((s) => s.length > 0);
  const jobId = parts[parts.length - 2];
  const job = jobId !== undefined ? ctx.registry.get(jobId) : undefined;
  if (job === undefined) {
    notFound(res, `Unknown job id "${jobId ?? ''}"`);
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  let emitted = 0;
  const writeEvent = (): void => {
    const current = ctx.registry.get(job.id);
    if (current === undefined) {
      return;
    }
    for (let i = emitted; i < current.events.length; i++) {
      const evt = current.events[i]!;
      res.write(`event: job\ndata: ${JSON.stringify({ type: evt.type, at: evt.at, data: evt.data })}\n\n`);
      emitted += 1;
    }
  };

  writeEvent();
  if (job.status === 'succeeded' || job.status === 'failed') {
    res.end();
    return;
  }

  const timer = setInterval(() => {
    writeEvent();
    const current = ctx.registry.get(job.id);
    if (current !== undefined && (current.status === 'succeeded' || current.status === 'failed')) {
      clearInterval(timer);
      res.end();
    }
  }, 500);

  req.on('close', () => {
    clearInterval(timer);
  });
}

async function dispatch(
  ctx: RouteContext,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  const url = new URL(req.url ?? '/', 'http://localhost');

  // SSE job progress stream: /api/projects/:id/jobs/:jobId/events
  if (req.method === 'GET' && url.pathname.endsWith('/events')) {
    await handleSse(ctx, url, req, res);
    return;
  }

  const match = matchRoute(routeTable(), req.method ?? 'GET', url.pathname);
  if (match === undefined) {
    notFound(res, `No route for ${req.method ?? 'GET'} ${url.pathname}`);
    return;
  }

  let body: unknown = null;
  if (req.method === 'POST') {
    try {
      body = await readJsonBody(req);
    } catch (err) {
      sendError(res, {
        status: 400,
        envelope: {
          ok: false,
          error: { code: 'INVALID_USAGE', message: `Invalid JSON body: ${err instanceof Error ? err.message : String(err)}` },
        },
      });
      return;
    }
  }

  try {
    const outcome = await match.entry.handler(ctx, match.params, body);
    if ('envelope' in outcome) {
      sendError(res, outcome);
    } else if ('stream' in outcome) {
      streamArtifact(res, outcome.stream);
    } else {
      sendJson(res, outcome.status, { ok: true, data: outcome.data });
    }
  } catch (err) {
    sendError(res, toHttpError(err));
  }
}

/**
 * Create the HTTP API server: node:http zero-dependency router wrapping
 * `WorkflowManager` in-process (same tier as CLI/MCP), with SSE job progress,
 * artifact downloads, and optional SPA static hosting.
 */
export function createServer(deps: ApiServerDeps = {}): Promise<ApiServer> {
  const manager = deps.manager ?? new WorkflowManager();
  const registry = new JobRegistry();
  const projects = new ProjectRegistry();
  const ctx: RouteContext = { manager, registry, projects };

  const server = createHttpServer((req, res) => {
    if (req.url !== undefined && req.url.startsWith(API_PREFIX)) {
      void dispatch(ctx, req, res).catch((err) => {
        if (!res.headersSent) {
          sendError(res, toHttpError(err));
        } else {
          res.end();
        }
      });
      return;
    }
    if (deps.webDistDir !== undefined) {
      void serveStaticFile(deps.webDistDir, req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
      return;
    }
    notFound(res, `No route for ${req.method ?? 'GET'} ${req.url ?? '/'}`);
  });

  const close = async (): Promise<void> => {
    await new Promise<void>((resolvePromise) => {
      server.close(() => resolvePromise());
    });
  };

  return Promise.resolve({ server, registry, projects, close });
}

/** Start the API server on a port (default 4173) — used by the `jlc-api` bin. */
export async function startServer(
  port = 4173,
  host = '0.0.0.0',
  deps: ApiServerDeps = {},
): Promise<ApiServer> {
  const api = await createServer(deps);
  await new Promise<void>((resolvePromise) => {
    api.server.listen(port, host, () => resolvePromise());
  });
  return api;
}
