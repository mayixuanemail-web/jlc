import { join } from 'node:path';
import { BridgeError } from '../errors.js';
import type { ManagedSession } from '../session.js';

export interface EditorEnvironmentInfo {
  version: string;
  isClient: boolean;
  isHalfOffline: boolean;
  isOffline: boolean;
  isOnline: boolean;
  projectsPaths: string[];
}

export interface ProjectDocBrief {
  uuid: string;
  name?: string;
  title?: string;
  friendlyName?: string;
  schematicUuid?: string;
  pcbUuid?: string;
  [key: string]: unknown;
}

export interface ProjectDocumentsSnapshot {
  projectInfo: Record<string, unknown> | null;
  boards: ProjectDocBrief[];
  schematics: ProjectDocBrief[];
  pages: ProjectDocBrief[];
  pcbs: ProjectDocBrief[];
}

export interface CreateEprj3ProjectOptions {
  friendlyName: string;
  projectName?: string;
  description?: string;
  ensureInitialBoard?: boolean;
  waitTimeoutMs?: number;
}

export interface CreatedEprj3Project {
  projectUuid: string;
  projectName: string;
  friendlyName: string;
  projectDir: string;
  manifestPath: string;
  projectsPaths: string[];
  boards: ProjectDocBrief[];
  schematics: ProjectDocBrief[];
  pages: ProjectDocBrief[];
  pcbs: ProjectDocBrief[];
}

export async function getEnvironmentInfo(
  session: ManagedSession,
): Promise<EditorEnvironmentInfo> {
  const res = await session.invoke<EditorEnvironmentInfo>(
    `
const projectsPaths = await eda.sys_FileSystem.getProjectsPaths();
return {
  version: eda.sys_Environment.getEditorCurrentVersion(),
  isClient: eda.sys_Environment.isClient(),
  isHalfOffline: eda.sys_Environment.isHalfOfflineMode(),
  isOffline: eda.sys_Environment.isOfflineMode(),
  isOnline: eda.sys_Environment.isOnlineMode(),
  projectsPaths: Array.isArray(projectsPaths) ? projectsPaths : [],
};
`,
  );
  return res;
}

/** Create a new folder-format `.eprj3` project and ensure schematic/PCB/board documents exist. */
export async function createEprj3Project(
  session: ManagedSession,
  options: CreateEprj3ProjectOptions,
): Promise<CreatedEprj3Project> {
  const waitTimeoutMs = options.waitTimeoutMs ?? 30_000;
  const ensureInitialBoard = options.ensureInitialBoard ?? true;

  const raw = await session.invoke<{
    ok: boolean;
    reason?: string;
    projectUuid?: string;
    projectInfo?: Record<string, unknown> | null;
    currentProject?: Record<string, unknown> | null;
    projectsPaths?: string[];
    boards?: ProjectDocBrief[];
    schematics?: ProjectDocBrief[];
    pages?: ProjectDocBrief[];
    pcbs?: ProjectDocBrief[];
    resolvedProjectName?: string;
    resolvedProjectDir?: string;
    resolvedManifestPath?: string;
  }>(
    `
const { friendlyName, projectName, description, ensureInitialBoard, waitTimeoutMs } = __CLI__.args;
const fmt = typeof EDMT_ProjectFileFormat !== 'undefined' ? EDMT_ProjectFileFormat.EPRJ3 : 'eprj3';
const projectUuid = await eda.dmt_Project.createProject(
  friendlyName,
  projectName,
  undefined,
  undefined,
  description,
  undefined,
  fmt,
);
if (!projectUuid) {
  return { ok: false, reason: 'createProject returned undefined' };
}
await eda.dmt_Project.waitForReady(projectUuid, waitTimeoutMs);
await new Promise(r => eda.sys_Timer.setTimeoutTimer('proj-open-' + Math.random(), 1500, r));
const opened = await eda.dmt_Project.openProject(projectUuid);
if (!opened) {
  return { ok: false, reason: 'openProject returned false after createProject' };
}
await eda.dmt_Project.waitForReady(projectUuid, waitTimeoutMs);
await new Promise(r => eda.sys_Timer.setTimeoutTimer('proj-open-' + Math.random(), 1500, r));

let boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
let schematics = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
let pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];

if (ensureInitialBoard && boards.length === 0) {
  if (schematics.length > 0 && pcbs.length > 0) {
    await eda.dmt_Board.createBoard(schematics[0].uuid, pcbs[0].uuid);
  } else {
    await eda.dmt_Board.createBoard();
  }
  await eda.dmt_Project.waitForReady(projectUuid, waitTimeoutMs);
await new Promise(r => eda.sys_Timer.setTimeoutTimer('proj-open-' + Math.random(), 1500, r));
  boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
  schematics = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
  pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
}

const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
const projectInfo = (await eda.dmt_Project.getProjectInfo(projectUuid)) || null;
const currentProject = (await eda.dmt_Project.getCurrentProjectInfo()) || null;
const projectsPaths = (await eda.sys_FileSystem.getProjectsPaths()) || [];

const rawName =
  (typeof currentProject?.name === 'string' && currentProject.name) ||
  projectName ||
  friendlyName;
let candidateName = rawName;
while (candidateName.startsWith('/')) {
  candidateName = candidateName.slice(1);
}

let resolvedProjectDir = '';
let resolvedManifestPath = '';
if (projectsPaths[0]) {
  const dir1 = projectsPaths[0] + '/' + candidateName;
  const man1 = dir1 + '/' + candidateName + '.eprj3';
  if (await eda.sys_FileSystem.existsPathInFileSystem(man1)) {
    resolvedProjectDir = dir1;
    resolvedManifestPath = man1;
  } else {
    resolvedProjectDir = dir1;
    resolvedManifestPath = man1;
  }
}

return {
  ok: true,
  projectUuid,
  projectInfo,
  currentProject,
  projectsPaths,
  boards,
  schematics,
  pages,
  pcbs,
  resolvedProjectName: candidateName,
  resolvedProjectDir,
  resolvedManifestPath,
};
`,
    {
      args: {
        friendlyName: options.friendlyName,
        projectName: options.projectName,
        description: options.description,
        ensureInitialBoard,
        waitTimeoutMs,
      },
      timeoutMs: Math.max(60_000, waitTimeoutMs + 15_000),
    },
  );

  if (!raw.ok || !raw.projectUuid) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to create .eprj3 project "${options.friendlyName}": ${raw.reason ?? 'unknown reason'}`,
      { friendlyName: options.friendlyName, projectName: options.projectName },
    );
  }

  const resolvedName =
    raw.resolvedProjectName ?? options.projectName ?? options.friendlyName;
  const projectsPaths = raw.projectsPaths ?? [];
  const projectDir =
    raw.resolvedProjectDir ||
    (projectsPaths[0] ? join(projectsPaths[0], resolvedName) : resolvedName);
  const manifestPath =
    raw.resolvedManifestPath || join(projectDir, `${resolvedName}.eprj3`);

  return {
    projectUuid: raw.projectUuid,
    projectName: resolvedName,
    friendlyName:
      (typeof raw.projectInfo?.friendlyName === 'string'
        ? raw.projectInfo.friendlyName
        : undefined) ?? options.friendlyName,
    projectDir,
    manifestPath,
    projectsPaths,
    boards: raw.boards ?? [],
    schematics: raw.schematics ?? [],
    pages: raw.pages ?? [],
    pcbs: raw.pcbs ?? [],
  };
}

export async function listProjectDocuments(
  session: ManagedSession,
): Promise<ProjectDocumentsSnapshot> {
  return await session.invoke<ProjectDocumentsSnapshot>(
    `
const projectInfo = (await eda.dmt_Project.getCurrentProjectInfo()) || null;
const boards = (await eda.dmt_Board.getAllBoardsInfo()) || [];
const schematics = (await eda.dmt_Schematic.getAllSchematicsInfo()) || [];
const pages = (await eda.dmt_Schematic.getAllSchematicPagesInfo()) || [];
const pcbs = (await eda.dmt_Pcb.getAllPcbsInfo()) || [];
return { projectInfo, boards, schematics, pages, pcbs };
`,
  );
}

export async function deleteProject(
  session: ManagedSession,
  projectUuid: string,
  waitTimeoutMs = 30_000,
): Promise<void> {
  const deleted = await session.invoke<boolean>(
    `
const { projectUuid, waitTimeoutMs } = __CLI__.args;
const ok = await eda.dmt_Project.deleteProject(projectUuid);
await eda.dmt_Project.waitForReady(undefined, waitTimeoutMs);
return Boolean(ok);
`,
    { args: { projectUuid, waitTimeoutMs } },
  );

  if (!deleted) {
    throw new BridgeError(
      'API_OPERATION_FAILED',
      `Failed to delete project "${projectUuid}"`,
      { projectUuid },
    );
  }
}
