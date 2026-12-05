import { useEffect, useRef, useState } from 'react';
import { api, ApiRequestError } from './api.js';
import { STATE_LABELS, WORKFLOW_ORDER, type ArtifactKind, type Job, type ProjectStatus, type ProjectSummary, type WorkflowState } from './types.js';
import { StatusTimeline } from './views.js';

const ALL_ARTIFACTS: Array<{ kind: ArtifactKind; label: string }> = [
  { kind: 'schematic_png', label: '原理图 PNG' },
  { kind: 'pcb_top_png', label: 'PCB 顶面 PNG' },
  { kind: 'pcb_bottom_png', label: 'PCB 底面 PNG' },
  { kind: 'gerber_zip', label: 'Gerber.zip' },
  { kind: 'bom_csv', label: 'BOM.csv' },
  { kind: 'cpl_csv', label: 'CPL.csv' },
  { kind: 'delivery_report_md', label: '交付报告 (Markdown)' },
  { kind: 'delivery_report_json', label: '交付报告 (JSON)' },
];

function gateButtonLabel(state: WorkflowState): string | null {
  switch (state) {
    case 'BOM_LOCKED':
      return '人工签收 Gate 1';
    case 'SCH_VERIFIED':
      return '人工签收 Gate 2';
    case 'DELIVERED':
      return '人工签收 Gate 3';
    default:
      return null;
  }
}

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): {
  data: T | null;
  error: string | null;
  loading: boolean;
  reload: () => void;
} {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const reload = () => setTick((t) => t + 1);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    fn()
      .then((result) => {
        if (!cancelled) {
          setData(result);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, tick]);
  return { data, error, loading, reload };
}

export function App() {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [newDir, setNewDir] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newPrompt, setNewPrompt] = useState('');
  const [notice, setNotice] = useState<string | null>(null);

  const refreshProjects = async () => {
    setProjects(await api.listProjects());
  };

  useEffect(() => {
    void refreshProjects().catch(() => setProjects([]));
  }, []);

  return (
    <main className="shell">
      <header className="topbar">
        <h1>JLC 硬件许愿台</h1>
        <span className="muted">声明式 IR 由 Agent 编写 · 本控制台只读 + 触发 + 签收</span>
      </header>

      <section className="projects">
        <h2>项目</h2>
        {projects === null ? (
          <p className="muted">正在加载项目列表…</p>
        ) : projects.length === 0 ? (
          <p className="muted">尚无注册项目。在下方以目录路径注册一个（目录内应有 wish.yaml，或现场填写标题与需求）。</p>
        ) : (
          <ul className="project-list">
            {projects.map((p) => (
              <li key={p.projectId}>
                <button
                  type="button"
                  className={activeId === p.projectId ? 'project active' : 'project'}
                  onClick={() => setActiveId(p.projectId)}
                >
                  <strong>{p.projectName ?? p.dir ?? p.projectId}</strong>
                  <span className="muted">
                    {p.currentState ? STATE_LABELS[p.currentState] : '未初始化'}
                    {p.invalidatedGates && p.invalidatedGates.length > 0
                      ? ` · 失效关卡: ${p.invalidatedGates.join(', ')}`
                      : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <form
          className="register-form"
          onSubmit={(e) => {
            e.preventDefault();
            void api
              .createProject({
                dir: newDir.trim(),
                ...(newTitle.trim().length > 0 ? { title: newTitle.trim() } : {}),
                ...(newPrompt.trim().length > 0 ? { prompt: newPrompt.trim() } : {}),
              })
              .then(() => {
                setNewDir('');
                setNewTitle('');
                setNewPrompt('');
                setNotice('项目已注册并初始化');
                void refreshProjects();
              })
              .catch((err: unknown) => {
                setNotice(err instanceof ApiRequestError ? `[${err.code}] ${err.message}` : String(err));
              });
          }}
        >
          <input
            placeholder="项目目录（绝对路径，含 wish.yaml 或留空现场生成）"
            value={newDir}
            onChange={(e) => setNewDir(e.target.value)}
          />
          <input
            placeholder="标题（可选，与需求成对用于生成 wish.yaml）"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
          />
          <input
            placeholder="自然语言需求（可选）"
            value={newPrompt}
            onChange={(e) => setNewPrompt(e.target.value)}
          />
          <button type="submit">注册项目</button>
        </form>
        {notice !== null && <p className="notice">{notice}</p>}
      </section>

      {activeId !== null && <ProjectConsole key={activeId} projectId={activeId} />}
    </main>
  );
}

function ProjectConsole({ projectId }: { projectId: string }) {
  const status = useAsync(() => api.getStatus(projectId), [projectId]);
  const state = status.data?.state.currentState ?? null;

  useEffect(() => {
    const handler = () => status.reload();
    window.addEventListener('jlc:status-refresh', handler);
    return () => {
      window.removeEventListener('jlc:status-refresh', handler);
    };
  }, [status.reload]);

  return (
    <section className="console">
      <h2>项目控制台</h2>
      {status.loading && <p className="muted">读取状态中…</p>}
      {status.error !== null && <p className="error">[{status.error}]</p>}
      {status.data !== null && (
        <>
          <StatusTimeline history={status.data.state.history} current={status.data.state.currentState} />
          {status.data.invalidatedGates.length > 0 && (
            <p className="warn">
              上游 IR 已改动，失效关卡：{status.data.invalidatedGates.join(', ')} — {status.data.reasons.join('；')}
            </p>
          )}
          <StageControls projectId={projectId} state={status.data.state.currentState} />
          <ArtifactPanel projectId={projectId} state={status.data.state.currentState} />
        </>
      )}
    </section>
  );
}

function StageControls({ projectId, state }: { projectId: string; state: WorkflowState | null }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const eventsRef = useRef<Array<{ type: string; at: string; data?: unknown }>>([]);

  const run = async (action: string, fn: () => Promise<unknown>) => {
    setBusy(action);
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(`${action} 完成`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? `[${err.code}] ${err.message}` : String(err));
    } finally {
      setBusy(null);
    }
  };

  const submitJob = async (kind: 'sch_compile' | 'pcb_compile' | 'run', auto: boolean, label: string) => {
    setBusy(label);
    setError(null);
    setDone(null);
    try {
      const { jobId } = await api.submitJob(projectId, kind, auto);
      setJob({ id: jobId, projectId, kind, auto, status: 'queued', createdAt: new Date().toISOString(), events: [] });
      setDone(null);
      void api
        .followJobEvents(jobId, (event) => {
          eventsRef.current.push({ ...event, at: event.at ?? new Date().toISOString() });
          setJob((prev) => (prev !== null && prev.id === jobId ? { ...prev, events: [...eventsRef.current] } : prev));
        })
        .then(() => setDone(`${label} 作业完成`))
        .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
      setBusy(null);
    } catch (err) {
      setBusy(null);
      setError(err instanceof ApiRequestError ? `[${err.code}] ${err.message}` : String(err));
    }
  };

  const act = (action: string, fn: () => Promise<unknown>) => {
    void run(action, fn).then(() => window.dispatchEvent(new Event('jlc:status-refresh')));
  };

  if (state === null) {
    return null;
  }

  return (
    <div className="controls">
      <h3>阶段操作</h3>
      <div className="btn-row">
        {state === 'INIT' && (
          <button type="button" disabled={busy !== null} onClick={() => act('校验规格', () => api.validateSpec(projectId))}>
            {busy === '校验规格' ? '执行中…' : '校验规格 + 安全围栏'}
          </button>
        )}
        {state === 'SPEC_DRAFT' && (
          <button type="button" disabled={busy !== null} onClick={() => act('解析 BOM', () => api.resolveBom(projectId).then(() => undefined))}>
            {busy === '解析 BOM' ? '执行中…' : '解析 BOM（黄金库 + 实库锁定）'}
          </button>
        )}
        {(state === 'GATE1_APPROVED' || state === 'SCH_COMPILED') && (
          <button type="button" disabled={busy !== null} onClick={() => submitJob('sch_compile', false, '编译原理图')}>
            {busy === '编译原理图' ? '提交中…' : '编译原理图（离线门禁 + PNG）'}
          </button>
        )}
        {(state === 'GATE2_APPROVED' || state === 'PCB_COMPILED' || state === 'PCB_VERIFIED') && (
          <button type="button" disabled={busy !== null} onClick={() => submitJob('pcb_compile', false, '编译 PCB')}>
            {busy === '编译 PCB' ? '提交中…' : '编译 PCB（布局布线铺铜 + 制造包）'}
          </button>
        )}
        <button
          type="button"
          className="run-all"
          disabled={busy !== null}
          onClick={() => submitJob('run', true, '一键全流程 --auto')}
        >
          {busy === '一键全流程 --auto' ? '提交中…' : '一键全流程（--auto）'}
        </button>
      </div>

      {state === 'BOM_LOCKED' && (
        <button type="button" className="gate" disabled={busy !== null} onClick={() => act('签收 Gate 1', () => api.approveGate(projectId, 'gate1'))}>
          {busy === '签收 Gate 1' ? '执行中…' : gateButtonLabel('BOM_LOCKED')}
        </button>
      )}
      {state === 'SCH_VERIFIED' && (
        <button type="button" className="gate" disabled={busy !== null} onClick={() => act('签收 Gate 2', () => api.approveGate(projectId, 'gate2'))}>
          {busy === '签收 Gate 2' ? '执行中…' : gateButtonLabel('SCH_VERIFIED')}
        </button>
      )}
      {state === 'DELIVERED' && (
        <button type="button" className="gate" disabled={busy !== null} onClick={() => act('签收 Gate 3', () => api.approveGate(projectId, 'gate3'))}>
          {busy === '签收 Gate 3' ? '执行中…' : gateButtonLabel('DELIVERED')}
        </button>
      )}

      {error !== null && <p className="error">{error}</p>}
      {done !== null && <p className="notice">{done}</p>}
      {job !== null && (
        <div className="job">
          <p>
            作业 <code>{job.id}</code>：{job.status}
            {job.error !== undefined && ` · ${job.error.code}: ${job.error.message}`}
          </p>
          <ul className="job-events">
            {job.events.slice(-8).map((event, i) => (
              <li key={i}>{event.type}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function ArtifactPanel({ projectId, state }: { projectId: string; state: WorkflowState | null }) {
  const available: ArtifactKind[] = [];
  if (state === null) {
    return null;
  }
  if (state === 'SCH_VERIFIED' || state === 'GATE2_APPROVED' || state === 'PCB_COMPILED' || state === 'PCB_VERIFIED' || state === 'DELIVERED' || state === 'GATE3_APPROVED') {
    available.push('schematic_png');
  }
  if (state === 'PCB_COMPILED' || state === 'PCB_VERIFIED' || state === 'DELIVERED' || state === 'GATE3_APPROVED') {
    available.push('pcb_top_png', 'pcb_bottom_png', 'gerber_zip', 'bom_csv', 'cpl_csv', 'delivery_report_md', 'delivery_report_json');
  }
  if (available.length === 0) {
    return null;
  }
  return (
    <div className="artifacts">
      <h3>交付物</h3>
      <ul className="artifact-list">
        {ALL_ARTIFACTS.filter((a) => available.includes(a.kind)).map((a) => (
          <li key={a.kind}>
            <a className="artifact-link" href={api.artifactUrl(projectId, a.kind)}>
              {a.label}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}
