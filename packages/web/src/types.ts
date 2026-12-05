export type WorkflowState =
  | 'INIT'
  | 'SPEC_DRAFT'
  | 'BOM_LOCKED'
  | 'GATE1_APPROVED'
  | 'SCH_COMPILED'
  | 'SCH_VERIFIED'
  | 'GATE2_APPROVED'
  | 'PCB_COMPILED'
  | 'PCB_VERIFIED'
  | 'DELIVERED'
  | 'GATE3_APPROVED';

export type GateName = 'gate1' | 'gate2' | 'gate3';

export interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

export interface ProjectSummary {
  projectId: string;
  projectName?: string;
  currentState?: WorkflowState;
  invalidatedGates?: GateName[];
  dir?: string;
}

export interface ProjectStatus {
  projectId: string;
  state: {
    projectName: string;
    projectDir: string;
    currentState: WorkflowState;
    mode: 'interactive' | 'auto';
    updatedAt: string;
    irHashes: Record<string, string | undefined>;
    gates: Record<string, unknown>;
    projectArtifacts?: Record<string, string | undefined>;
    history: Array<{ timestamp: string; from: string; to: string; reason: string }>;
  };
  invalidatedGates: GateName[];
  reasons: string[];
}

export interface Job {
  id: string;
  projectId: string;
  kind: 'sch_compile' | 'pcb_compile' | 'run';
  auto: boolean;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  result?: unknown;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  events: Array<{ type: string; at: string; data?: unknown }>;
}

export type ArtifactKind =
  | 'schematic_png'
  | 'pcb_top_png'
  | 'pcb_bottom_png'
  | 'gerber_zip'
  | 'bom_csv'
  | 'cpl_csv'
  | 'delivery_report_md'
  | 'delivery_report_json';

export interface AuditReport {
  ok: boolean;
  stage: 'schematic' | 'full';
  gates: Array<{ gateId: string; gateName: string; ok: boolean; issues: unknown[] }>;
  netlistAudit: { ok: boolean; irPinCount: number; schPinCount: number; pcbPinCount: number; diffs: unknown[] };
  totalDurationMs: number;
}

export const GATE_LABELS: Record<GateName, string> = {
  gate1: 'Gate 1 · 规格与 BOM',
  gate2: 'Gate 2 · 原理图',
  gate3: 'Gate 3 · PCB 与打样包',
};

export const STATE_LABELS: Record<WorkflowState, string> = {
  INIT: '待澄清',
  SPEC_DRAFT: '规格已校验',
  BOM_LOCKED: 'BOM 已锁定',
  GATE1_APPROVED: 'Gate 1 已签收',
  SCH_COMPILED: '原理图已编译',
  SCH_VERIFIED: '原理图已验证',
  GATE2_APPROVED: 'Gate 2 已签收',
  PCB_COMPILED: 'PCB 已编译',
  PCB_VERIFIED: 'PCB 已验证',
  DELIVERED: '制造包已交付',
  GATE3_APPROVED: 'Gate 3 已签收',
};

export const WORKFLOW_ORDER: WorkflowState[] = [
  'INIT',
  'SPEC_DRAFT',
  'BOM_LOCKED',
  'GATE1_APPROVED',
  'SCH_COMPILED',
  'SCH_VERIFIED',
  'GATE2_APPROVED',
  'PCB_COMPILED',
  'PCB_VERIFIED',
  'DELIVERED',
  'GATE3_APPROVED',
];
