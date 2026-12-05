import { cleanup, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/App.js';
import { api } from '../src/api.js';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface CallRecord {
  method: string;
  url: string;
  body: unknown;
}

function createFetchStub(initialRoutes: Record<string, (body: unknown) => Response | Promise<Response>>) {
  const calls: CallRecord[] = [];
  const routes = { ...initialRoutes };
  const fetchStub = vi.fn(async (url: string | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = init?.body !== undefined ? JSON.parse(String(init.body)) : null;
    calls.push({ method, url: String(url), body });
    const key = `${method} ${String(url)}`;
    const handler = routes[key];
    if (handler === undefined) {
      return jsonResponse({ ok: false, error: { code: 'INVALID_USAGE', message: `no stub for ${key}` } }, 404);
    }
    return await handler(body);
  });
  vi.stubGlobal('fetch', fetchStub);
  return {
    calls,
    setRoute(key: string, handler: (body: unknown) => Response | Promise<Response>) {
      routes[key] = handler;
    },
  };
}

const PROJECT_SUMMARY = {
  projectId: 'proj-1',
  projectName: 'bench-01-usbc-ldo',
  currentState: 'BOM_LOCKED' as const,
};

function statusPayload(currentState: string) {
  return {
    projectId: 'proj-1',
    state: {
      projectName: 'bench-01-usbc-ldo',
      projectDir: '/tmp/bench',
      currentState,
      mode: 'interactive',
      updatedAt: '2026-12-05T00:00:00.000Z',
      irHashes: {},
      gates: {},
      history: [
        { timestamp: '2026-12-05T00:00:00.000Z', from: 'INIT', to: currentState, reason: 'test' },
      ],
    },
    invalidatedGates: [],
    reasons: [],
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('@jlc/web SPA views', () => {
  it('renders the console shell and registers a project through the API', async () => {
    const stub = createFetchStub({
      'GET /api/projects': () => jsonResponse({ ok: true, data: { projects: [] } }),
      'POST /api/projects': () => jsonResponse({ ok: true, data: { projectId: 'proj-1' } }),
    });

    render(<App />);
    expect(screen.getByText('JLC 硬件许愿台')).toBeDefined();
    expect(screen.getByPlaceholderText(/项目目录/)).toBeDefined();

    fireEvent.change(screen.getByPlaceholderText(/项目目录/), { target: { value: '/tmp/bench' } });
    fireEvent.click(screen.getByText('注册项目'));

    await waitFor(() => {
      expect(stub.calls.some((c) => c.method === 'POST' && c.url === '/api/projects' && (c.body as { dir?: string }).dir === '/tmp/bench')).toBe(true);
    });
  });

  it('shows the gate-1 sign-off button at BOM_LOCKED and approves with a POST', async () => {
    const stub = createFetchStub({
      'GET /api/projects': () => jsonResponse({ ok: true, data: { projects: [PROJECT_SUMMARY] } }),
      'GET /api/projects/proj-1/status': () => jsonResponse({ ok: true, data: statusPayload('BOM_LOCKED') }),
      'POST /api/projects/proj-1/gates/gate1/approve': () => jsonResponse({ ok: true, data: { state: statusPayload('GATE1_APPROVED').state } }),
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('bench-01-usbc-ldo').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByText('bench-01-usbc-ldo'));

    const gateButton = await screen.findByText('人工签收 Gate 1');
    fireEvent.click(gateButton);

    await waitFor(() => {
      const approveCall = stub.calls.find((c) => c.url === '/api/projects/proj-1/gates/gate1/approve');
      expect(approveCall?.method).toBe('POST');
      expect(approveCall?.body).toEqual({});
    });
  });

  it('hides gate buttons until the matching state is reached', async () => {
    const stub = createFetchStub({
      'GET /api/projects': () => jsonResponse({ ok: true, data: { projects: [PROJECT_SUMMARY] } }),
      'GET /api/projects/proj-1/status': () => jsonResponse({ ok: true, data: statusPayload('INIT') }),
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('bench-01-usbc-ldo').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByText('bench-01-usbc-ldo'));

    await waitFor(() => {
      expect(screen.getByText('校验规格 + 安全围栏')).toBeDefined();
    });
    expect(screen.queryByText('人工签收 Gate 1')).toBeNull();
  });

  it('artifact links appear only after schematic verification', async () => {
    const stub = createFetchStub({
      'GET /api/projects': () => jsonResponse({ ok: true, data: { projects: [PROJECT_SUMMARY] } }),
      'GET /api/projects/proj-1/status': () => jsonResponse({ ok: true, data: statusPayload('SCH_VERIFIED') }),
    });

    render(<App />);
    await waitFor(() => {
      expect(screen.getAllByText('bench-01-usbc-ldo').length).toBeGreaterThan(0);
    });
    fireEvent.click(screen.getByText('bench-01-usbc-ldo'));

    await waitFor(() => {
      expect(screen.getByText('原理图 PNG')).toBeDefined();
    });
    expect(screen.queryByText('Gerber.zip')).toBeNull();
  });

  it('api client posts gate approvals with the expected envelope', async () => {
    const stub = createFetchStub({
      'POST /api/projects/proj-1/gates/gate2/approve': () => jsonResponse({ ok: true, data: { state: statusPayload('GATE2_APPROVED').state } }),
    });

    await api.approveGate('proj-1', 'gate2', 'alice');
    const call = stub.calls[0];
    expect(call?.method).toBe('POST');
    expect(call?.url).toBe('/api/projects/proj-1/gates/gate2/approve');
    expect(call?.body).toEqual({ approvedBy: 'alice' });
  });
});
