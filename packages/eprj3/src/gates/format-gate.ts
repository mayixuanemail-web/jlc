import type { GateIssue, GateResult } from '@jlc/ir';
import { CANVAS_ALLOWED_DOC_TYPES } from '../geometry.js';
import type { ResolvedDoc } from '../line-log.js';
import type { Eprj3Project } from '../model.js';

function checkMainDocLast(
  docs: ResolvedDoc[],
  expectedMainType: string,
  filePath: string,
  issues: GateIssue[],
): void {
  const activeDocs = docs.filter((d) => !d.deletedDoc);
  if (activeDocs.length === 0) return;
  const lastDoc = activeDocs[activeDocs.length - 1]!;
  if (lastDoc.docType !== expectedMainType) {
    issues.push({
      code: 'FMT006',
      severity: 'error',
      location: { file: filePath },
      message: `Main document '${expectedMainType}' must be the last DOCHEAD in container, found '${lastDoc.docType}'`,
      hint: `Reorder embedded library documents before '${expectedMainType}'`,
    });
  }
}

function checkCanvasWhitelist(
  docs: ResolvedDoc[],
  filePath: string,
  issues: GateIssue[],
): void {
  for (const doc of docs) {
    if (doc.deletedDoc) continue;
    if (doc.byType.has('CANVAS') && !CANVAS_ALLOWED_DOC_TYPES.has(doc.docType)) {
      issues.push({
        code: 'FMT007',
        severity: 'error',
        location: { file: filePath },
        message: `Document '${doc.uuid}' (${doc.docType}) contains forbidden CANVAS record`,
        hint: 'CANVAS is only allowed in SCH_PAGE, SYMBOL, SIMULATION, PCB, FOOTPRINT, PANEL, PANEL_LIB',
      });
    }
  }
}

/** G1: Offline `.eprj3` container, line-log, order, and reference integrity gate (`FMT001`–`FMT012`). */
export function runFormatGate(project: Eprj3Project): GateResult {
  const start = performance.now();
  const issues: GateIssue[] = [];

  if (!project.manifestValid) {
    issues.push({
      code: 'FMT001',
      severity: 'error',
      location: { file: project.manifestPath },
      message: project.manifestError ?? 'Invalid .eprj3 manifest',
    });
  }

  for (const missingPath of project.expectedFilesMissing) {
    issues.push({
      code: 'FMT002',
      severity: 'error',
      location: { file: missingPath },
      message: `Referenced project file is missing on disk: ${missingPath}`,
    });
  }

  const allContainers = [
    ...project.sheets.map((s) => ({
      filePath: s.filePath,
      parsed: s.parsed,
      docs: s.docs,
      expectedMain: 'SCH_PAGE' as string | null,
    })),
    ...project.auxFiles.map((a) => ({
      filePath: a.filePath,
      parsed: a.parsed,
      docs: a.docs,
      expectedMain: null,
    })),
    ...project.pcbs.map((p) => ({
      filePath: p.filePath,
      parsed: p.parsed,
      docs: p.docs,
      expectedMain: 'PCB' as string | null,
    })),
    ...project.panels.map((pn) => ({
      filePath: pn.filePath,
      parsed: pn.parsed,
      docs: pn.docs,
      expectedMain: 'PANEL' as string | null,
    })),
  ];

  for (const container of allContainers) {
    for (const lineIssue of container.parsed.issues) {
      issues.push({
        code: lineIssue.code,
        severity: 'error',
        location: { file: container.filePath },
        message: lineIssue.message,
      });
    }
    if (container.expectedMain) {
      checkMainDocLast(
        container.docs,
        container.expectedMain,
        container.filePath,
        issues,
      );
    }
    checkCanvasWhitelist(container.docs, container.filePath, issues);
  }

  for (const sheet of project.sheets) {
    for (const comp of sheet.components) {
      if (comp.symbolUuid !== '' && !sheet.symbols.has(comp.symbolUuid)) {
        issues.push({
          code: 'FMT008',
          severity: 'error',
          location: { file: sheet.filePath, ref: comp.designator || comp.id },
          message: `Component '${comp.designator || comp.id}' references missing embedded SYMBOL '${comp.symbolUuid}'`,
        });
      }
      if (comp.deviceUuid !== '' && !sheet.devices.has(comp.deviceUuid)) {
        issues.push({
          code: 'FMT008',
          severity: 'error',
          location: { file: sheet.filePath, ref: comp.designator || comp.id },
          message: `Component '${comp.designator || comp.id}' references missing embedded DEVICE '${comp.deviceUuid}'`,
        });
      }
    }

    for (const seg of sheet.wireSegments) {
      if (seg.wireGroupId === '' || !sheet.wireGroups.has(seg.wireGroupId)) {
        issues.push({
          code: 'FMT009',
          severity: 'error',
          location: { file: sheet.filePath, x: seg.startX, y: seg.startY },
          message: `Schematic LINE '${seg.id}' references missing WIRE group '${seg.wireGroupId}'`,
        });
      }
    }
  }

  for (const pcb of project.pcbs) {
    const compIds = new Set(pcb.components.map((c) => c.id));
    const declaredNetSet = new Set(pcb.declaredNets);

    for (const comp of pcb.components) {
      if (comp.footprintUuid !== '' && !pcb.footprints.has(comp.footprintUuid)) {
        issues.push({
          code: 'FMT008',
          severity: 'error',
          location: { file: pcb.filePath, ref: comp.designator || comp.id },
          message: `PCB component '${comp.designator || comp.id}' references missing embedded FOOTPRINT '${comp.footprintUuid}'`,
        });
      }
    }

    const hasBoardContent =
      pcb.components.length > 0 ||
      pcb.padNetsRaw.length > 0 ||
      pcb.tracks.length > 0 ||
      pcb.vias.length > 0 ||
      pcb.pours.length > 0 ||
      pcb.declaredNets.length > 0;

    if (hasBoardContent && !pcb.hasEmptyNet) {
      issues.push({
        code: 'FMT010',
        severity: 'error',
        location: { file: pcb.filePath },
        message: 'Populated PCB is missing mandatory empty net record ["NET",""]',
      });
    }

    for (const netName of pcb.declaredNetsOrderViolations) {
      issues.push({
        code: 'FMT011',
        severity: 'error',
        location: { file: pcb.filePath, net: netName },
        message: `Named NET '${netName}' is declared after PAD_NET records`,
      });
    }

    for (const pn of pcb.padNetsRaw) {
      if (!compIds.has(pn.componentId)) {
        issues.push({
          code: 'FMT012',
          severity: 'error',
          location: { file: pcb.filePath, net: pn.netName, pin: pn.padNum },
          message: `PAD_NET '${pn.id}' references missing PCB COMPONENT '${pn.componentId}'`,
        });
      }
      if (pn.netName !== '' && !declaredNetSet.has(pn.netName)) {
        issues.push({
          code: 'FMT012',
          severity: 'error',
          location: { file: pcb.filePath, net: pn.netName, pin: pn.padNum },
          message: `PAD_NET '${pn.id}' references undeclared NET '${pn.netName}'`,
        });
      }
    }

    for (const track of pcb.tracks) {
      if (track.netName !== '' && !declaredNetSet.has(track.netName)) {
        issues.push({
          code: 'FMT012',
          severity: 'error',
          location: { file: pcb.filePath, net: track.netName, x: track.startX, y: track.startY },
          message: `PCB track '${track.id}' references undeclared NET '${track.netName}'`,
        });
      }
    }

    for (const via of pcb.vias) {
      if (via.netName !== '' && !declaredNetSet.has(via.netName)) {
        issues.push({
          code: 'FMT012',
          severity: 'error',
          location: { file: pcb.filePath, net: via.netName, x: via.x, y: via.y },
          message: `PCB via '${via.id}' references undeclared NET '${via.netName}'`,
        });
      }
    }

    for (const pour of pcb.pours) {
      if (pour.netName !== '' && !declaredNetSet.has(pour.netName)) {
        issues.push({
          code: 'FMT012',
          severity: 'error',
          location: { file: pcb.filePath, net: pour.netName },
          message: `PCB pour '${pour.id}' references undeclared NET '${pour.netName}'`,
        });
      }
    }
  }

  return {
    gateId: 'G1',
    gateName: 'Format & Container Integrity',
    ok: !issues.some((i) => i.severity === 'error'),
    checkedAt: new Date().toISOString(),
    durationMs: Math.round((performance.now() - start) * 100) / 100,
    issues,
  };
}
