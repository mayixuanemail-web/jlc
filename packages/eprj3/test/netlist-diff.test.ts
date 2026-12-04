import { describe, expect, it } from 'vitest';
import {
  auditNetlists,
  diffEprj3Projects,
  loadEprj3Project,
  runAllOfflineGates,
} from '../src/index.js';
import {
  buildCleanBench01Files,
  createCleanBench01ProjectOnDisk,
  loadBench01Circuit,
  withTempDir,
  writeSyntheticProject,
} from './helpers/synthetic-project.js';

describe('3-way netlist audit, semantic diff, and full offline suite', () => {
  it('passes all 5 offline gates and 3-way netlist audit under 500ms on clean bench-01 project', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-suite-ok-', async (dir) => {
      await createCleanBench01ProjectOnDisk(dir);
      const proj = await loadEprj3Project(dir);
      const suite = runAllOfflineGates(proj, { circuitIR: circuit });

      expect(suite.ok).toBe(true);
      expect(suite.gates).toHaveLength(5);
      for (const g of suite.gates) {
        expect(g.ok).toBe(true);
        expect(g.issues).toEqual([]);
      }
      expect(suite.netlistAudit.ok).toBe(true);
      expect(suite.netlistAudit.diffs).toEqual([]);
      expect(suite.netlistAudit.irPinCount).toBe(suite.netlistAudit.schPinCount);
      expect(suite.netlistAudit.schPinCount).toBe(suite.netlistAudit.pcbPinCount);
      expect(suite.totalDurationMs).toBeLessThan(500);
    });
  });

  it('reports all 5 netlist diff statuses (missing_in_sch, extra_in_sch, missing_in_pcb, extra_in_pcb, mismatch)', async () => {
    const circuit = await loadBench01Circuit();
    await withTempDir('jlc-net-audit-', async (dir) => {
      const files = buildCleanBench01Files();
      const mainSch = files.schDocs[files.schDocs.length - 1]!;
      const pcbMain = files.pcbDocs[files.pcbDocs.length - 1]!;

      // 1. missing_in_pcb: clear H1.4 PAD_NET
      const h1p4PadNet = pcbMain.records.find(
        (r) => r.header.id === '["PAD_NET","pc_h1","4","ph4"]',
      )!;
      (h1p4PadNet.payload as Record<string, unknown>).padNet = '';

      // 2. extra_in_pcb: assign J1.A6 NC pad to CC1 in PCB
      const j1a6PadNet = pcbMain.records.find(
        (r) => r.header.id === '["PAD_NET","pc_j1","A6","pa6"]',
      )!;
      (j1a6PadNet.payload as Record<string, unknown>).padNet = 'CC1';

      // 3. mismatch: wire R3.2 to VBUS in SCH while IR/PCB expect LED_A
      const r3p2SchNet = mainSch.records.find((r) => r.header.id === 'w_r3_2_net')!;
      (r3p2SchNet.payload as Record<string, unknown>).value = 'VBUS';

      // 4. missing_in_sch: remove J1.A5 wire so it drops out of schematic nets
      mainSch.records = mainSch.records.filter(
        (r) =>
          r.header.id !== 'w_j1_a5' &&
          r.header.id !== 'w_j1_a5_seg' &&
          r.header.id !== 'w_j1_a5_net',
      );

      await writeSyntheticProject(dir, files);
      const proj = await loadEprj3Project(dir);

      // 5. extra_in_sch: remove R1.2 from CircuitIR so R1.2 in SCH & PCB becomes extra
      const modCircuit = structuredClone(circuit);
      const gndNet = modCircuit.nets.find((n) => n.name === 'GND')!;
      gndNet.connections = gndNet.connections.filter(
        (c) => !(c.ref === 'R1' && c.pin === '2'),
      );

      const audit = auditNetlists(proj, modCircuit);
      expect(audit.ok).toBe(false);
      expect(audit.diffs.map((d) => d.status)).toEqual(
        expect.arrayContaining([
          'missing_in_sch',
          'extra_in_sch',
          'missing_in_pcb',
          'extra_in_pcb',
          'mismatch',
        ]),
      );
    });
  });

  it('computes semantic diff across schematic and PCB snapshots', async () => {
    await withTempDir('jlc-diff-a-', async (dirA) => {
      await withTempDir('jlc-diff-b-', async (dirB) => {
        await createCleanBench01ProjectOnDisk(dirA);

        const filesB = buildCleanBench01Files();
        const mainSchB = filesB.schDocs[filesB.schDocs.length - 1]!;
        const r1Val = mainSchB.records.find((r) => r.header.id === 'c_r1_val')!;
        (r1Val.payload as Record<string, unknown>).value = '10k';

        const pcbMainB = filesB.pcbDocs[filesB.pcbDocs.length - 1]!;
        const pcU1 = pcbMainB.records.find((r) => r.header.id === 'pc_u1')!;
        (pcU1.payload as Record<string, unknown>).x = 740;
        pcbMainB.records = pcbMainB.records.filter((r) => r.header.id !== 'tr_leda_1');

        await writeSyntheticProject(dirB, filesB);

        const projA = await loadEprj3Project(dirA);
        const projB = await loadEprj3Project(dirB);
        const delta = diffEprj3Projects(projA, projB);

        expect(delta.hasChanges).toBe(true);
        expect(delta.schematic.modifiedComponents).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ ref: 'R1' }),
          ]),
        );
        expect(delta.pcb.modifiedComponents).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ ref: 'U1' }),
          ]),
        );
        expect(delta.pcb.trackCountDelta).toBe(-1);
      });
    });
  });
});
