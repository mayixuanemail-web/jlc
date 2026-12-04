import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BomLockSchema,
  CircuitIRSchema,
  HardwareSpecSchema,
  PcbIRSchema,
  parseJsonFile,
  parseYamlFile,
  sha256CanonicalJson,
  validateCircuitAgainstBom,
  validatePcbAgainstCircuit,
  type BomLock,
  type CircuitIR,
  type HardwareSpec,
  type PcbIR,
} from '../src/index.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const BENCH_DIR = resolve(__dirname, '../../../benchmarks/bench-01-usbc-ldo');

function makeSeedBom(specSha256: string): BomLock {
  return BomLockSchema.parse({
    projectName: 'bench-01-usbc-ldo',
    specSha256,
    parts: [
      {
        partKey: 'usbc-16p',
        lcscId: 'C2765186',
        deviceUuid: 'dev-usbc',
        symbolUuid: 'sym-usbc',
        footprintUuid: 'fp-usbc',
        jlcTier: 'basic',
        value: 'TYPE-C-16P',
        package: 'TYPE-C-SMD',
        pins: [
          { number: 'A1', name: 'GND', electricalType: 'power' },
          { number: 'A4', name: 'VBUS', electricalType: 'power' },
          { number: 'A5', name: 'CC1', electricalType: 'passive' },
          { number: 'B5', name: 'CC2', electricalType: 'passive' },
          { number: 'A6', name: 'DP1', electricalType: 'bidirectional' },
          { number: 'A7', name: 'DN1', electricalType: 'bidirectional' },
        ],
        footprintBboxMil: { minX: -180, minY: -150, maxX: 180, maxY: 150 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'res-5k1-0603',
        lcscId: 'C23186',
        deviceUuid: 'dev-r5k1',
        symbolUuid: 'sym-r',
        footprintUuid: 'fp-0603',
        jlcTier: 'basic',
        value: '5.1k',
        package: '0603',
        pins: [
          { number: '1', name: '1', electricalType: 'passive' },
          { number: '2', name: '2', electricalType: 'passive' },
        ],
        footprintBboxMil: { minX: -50, minY: -25, maxX: 50, maxY: 25 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'res-1k-0603',
        lcscId: 'C21190',
        deviceUuid: 'dev-r1k',
        symbolUuid: 'sym-r',
        footprintUuid: 'fp-0603',
        jlcTier: 'basic',
        value: '1k',
        package: '0603',
        pins: [
          { number: '1', name: '1', electricalType: 'passive' },
          { number: '2', name: '2', electricalType: 'passive' },
        ],
        footprintBboxMil: { minX: -50, minY: -25, maxX: 50, maxY: 25 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'ldo-ams1117-3v3',
        lcscId: 'C6186',
        deviceUuid: 'dev-ldo',
        symbolUuid: 'sym-ldo',
        footprintUuid: 'fp-sot223',
        jlcTier: 'basic',
        value: 'AMS1117-3.3',
        package: 'SOT-223',
        pins: [
          { number: '1', name: 'GND', electricalType: 'power' },
          { number: '2', name: 'VOUT', electricalType: 'power' },
          { number: '3', name: 'VIN', electricalType: 'power' },
        ],
        footprintBboxMil: { minX: -140, minY: -140, maxX: 140, maxY: 140 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'cap-10uf-0805',
        lcscId: 'C15850',
        deviceUuid: 'dev-c10u',
        symbolUuid: 'sym-c',
        footprintUuid: 'fp-0805',
        jlcTier: 'basic',
        value: '10uF',
        package: '0805',
        pins: [
          { number: '1', name: '1', electricalType: 'passive' },
          { number: '2', name: '2', electricalType: 'passive' },
        ],
        footprintBboxMil: { minX: -60, minY: -35, maxX: 60, maxY: 35 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'cap-100nf-0603',
        lcscId: 'C14663',
        deviceUuid: 'dev-c100n',
        symbolUuid: 'sym-c',
        footprintUuid: 'fp-0603',
        jlcTier: 'basic',
        value: '100nF',
        package: '0603',
        pins: [
          { number: '1', name: '1', electricalType: 'passive' },
          { number: '2', name: '2', electricalType: 'passive' },
        ],
        footprintBboxMil: { minX: -50, minY: -25, maxX: 50, maxY: 25 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'led-green-0603',
        lcscId: 'C72043',
        deviceUuid: 'dev-led',
        symbolUuid: 'sym-led',
        footprintUuid: 'fp-0603-led',
        jlcTier: 'basic',
        value: 'GREEN',
        package: '0603',
        pins: [
          { number: '1', name: 'K', electricalType: 'passive' },
          { number: '2', name: 'A', electricalType: 'passive' },
        ],
        footprintBboxMil: { minX: -50, minY: -25, maxX: 50, maxY: 25 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
      {
        partKey: 'hdr-1x4-254',
        lcscId: 'C492405',
        deviceUuid: 'dev-hdr',
        symbolUuid: 'sym-hdr4',
        footprintUuid: 'fp-hdr4',
        jlcTier: 'extended',
        value: 'HDR-1x4',
        package: 'HDR-2.54-1x4',
        pins: [
          { number: '1', name: '1', electricalType: 'passive' },
          { number: '2', name: '2', electricalType: 'passive' },
          { number: '3', name: '3', electricalType: 'passive' },
          { number: '4', name: '4', electricalType: 'passive' },
        ],
        footprintBboxMil: { minX: -60, minY: -220, maxX: 60, maxY: 220 },
        verifiedAt: '2026-12-04T00:00:00Z',
      },
    ],
  });
}

async function loadBenchFixtures(): Promise<{
  spec: HardwareSpec;
  bom: BomLock;
  circuit: CircuitIR;
  pcb: PcbIR;
}> {
  const spec = await parseYamlFile(
    resolve(BENCH_DIR, 'spec.yaml'),
    HardwareSpecSchema,
  );
  const bom = makeSeedBom(sha256CanonicalJson(spec));
  const circuit = await parseJsonFile(
    resolve(BENCH_DIR, 'circuit.ir.json'),
    CircuitIRSchema,
  );
  const pcb = await parseJsonFile(
    resolve(BENCH_DIR, 'pcb.ir.json'),
    PcbIRSchema,
  );
  return { spec, bom, circuit, pcb };
}

describe('on-disk bench-01 fixtures & cross-stage IR validators', () => {
  it('loads on-disk bench-01 IR files, verifies SHA-256 chain, and passes all validators', async () => {
    const { spec, bom, circuit, pcb } = await loadBenchFixtures();

    expect(circuit.bomSha256).toBe(sha256CanonicalJson(bom));
    expect(pcb.circuitSha256).toBe(sha256CanonicalJson(circuit));
    expect(pcb.board).toEqual(spec.board);

    expect(validateCircuitAgainstBom(circuit, bom)).toEqual({ ok: true, issues: [] });
    expect(validatePcbAgainstCircuit(pcb, circuit)).toEqual({ ok: true, issues: [] });
  });

  it('validateCircuitAgainstBom catches component and block rule violations (CIRCUIT_TOO_MANY_COMPONENTS, DUPLICATE_REF, UNKNOWN_BLOCK_ID, UNKNOWN_PART_KEY)', async () => {
    const { bom, circuit } = await loadBenchFixtures();

    const tooMany = structuredClone(circuit);
    for (let idx = 1; idx <= 30; idx++) {
      tooMany.components.push({
        ref: `X${idx}`,
        partKey: 'res-1k-0603',
        blockId: 'io_ind',
        attributes: {},
      });
    }
    expect(
      validateCircuitAgainstBom(tooMany, bom).issues.map((i) => i.code),
    ).toContain('CIRCUIT_TOO_MANY_COMPONENTS');

    const dupRef = structuredClone(circuit);
    dupRef.components.push({
      ref: 'R1',
      partKey: 'res-5k1-0603',
      blockId: 'usb_in',
      attributes: {},
    });
    expect(
      validateCircuitAgainstBom(dupRef, bom).issues.map((i) => i.code),
    ).toContain('DUPLICATE_REF');

    const badBlock = structuredClone(circuit);
    badBlock.components[0]!.blockId = 'missing_block';
    expect(
      validateCircuitAgainstBom(badBlock, bom).issues.map((i) => i.code),
    ).toContain('UNKNOWN_BLOCK_ID');

    const unknownPart = structuredClone(circuit);
    unknownPart.components[0]!.partKey = 'non-existent-part';
    expect(
      validateCircuitAgainstBom(unknownPart, bom).issues.map((i) => i.code),
    ).toContain('UNKNOWN_PART_KEY');
  });

  it('validateCircuitAgainstBom catches net and pin rule violations (DUPLICATE_NET_NAME, UNKNOWN_NET_COMPONENT, HALLUCINATED_PIN, PIN_MULTI_NET, DUPLICATE_NET_ENDPOINT)', async () => {
    const { bom, circuit } = await loadBenchFixtures();

    const dupNet = structuredClone(circuit);
    dupNet.nets.push({
      name: 'CC1',
      kind: 'signal',
      connections: [{ ref: 'J1', pin: 'A6' }],
    });
    expect(
      validateCircuitAgainstBom(dupNet, bom).issues.map((i) => i.code),
    ).toContain('DUPLICATE_NET_NAME');

    const unknownNetComp = structuredClone(circuit);
    unknownNetComp.nets[0]!.connections.push({ ref: 'U99', pin: '1' });
    expect(
      validateCircuitAgainstBom(unknownNetComp, bom).issues.map((i) => i.code),
    ).toContain('UNKNOWN_NET_COMPONENT');

    const hallucinatedPin = structuredClone(circuit);
    hallucinatedPin.nets[0]!.connections.push({ ref: 'U1', pin: '99' });
    expect(
      validateCircuitAgainstBom(hallucinatedPin, bom).issues.map((i) => i.code),
    ).toContain('HALLUCINATED_PIN');

    const multiNet = structuredClone(circuit);
    multiNet.nets[1]!.connections.push({ ref: 'R1', pin: '1' }); // already on CC1
    expect(
      validateCircuitAgainstBom(multiNet, bom).issues.map((i) => i.code),
    ).toContain('PIN_MULTI_NET');

    const dupEp = structuredClone(circuit);
    dupEp.nets[0]!.connections.push({ ref: 'J1', pin: 'A4' });
    expect(
      validateCircuitAgainstBom(dupEp, bom).issues.map((i) => i.code),
    ).toContain('DUPLICATE_NET_ENDPOINT');
  });

  it('validateCircuitAgainstBom catches noConnect rule violations (UNKNOWN_NC_COMPONENT, HALLUCINATED_NC_PIN, NC_PIN_CONNECTED)', async () => {
    const { bom, circuit } = await loadBenchFixtures();

    const unknownNcComp = structuredClone(circuit);
    unknownNcComp.noConnect.push({ ref: 'Q99', pin: '1' });
    expect(
      validateCircuitAgainstBom(unknownNcComp, bom).issues.map((i) => i.code),
    ).toContain('UNKNOWN_NC_COMPONENT');

    const badNcPin = structuredClone(circuit);
    badNcPin.noConnect.push({ ref: 'J1', pin: 'Z9' });
    expect(
      validateCircuitAgainstBom(badNcPin, bom).issues.map((i) => i.code),
    ).toContain('HALLUCINATED_NC_PIN');

    const ncConnected = structuredClone(circuit);
    ncConnected.noConnect.push({ ref: 'J1', pin: 'A5' }); // already on CC1
    expect(
      validateCircuitAgainstBom(ncConnected, bom).issues.map((i) => i.code),
    ).toContain('NC_PIN_CONNECTED');
  });

  it('validateCircuitAgainstBom validates all 5 DesignIntentRule kinds (positive & negative: UNKNOWN_INTENT_REF, UNKNOWN_INTENT_NET, HALLUCINATED_INTENT_PIN)', async () => {
    const { bom, circuit } = await loadBenchFixtures();

    // Positive voltage_divider test
    const withDivider = structuredClone(circuit);
    withDivider.components.push(
      { ref: 'R4', partKey: 'res-5k1-0603', blockId: 'io_ind', attributes: {} },
      { ref: 'R5', partKey: 'res-1k-0603', blockId: 'io_ind', attributes: {} },
    );
    withDivider.nets[0]!.connections.push({ ref: 'R4', pin: '1' }); // VBUS
    withDivider.nets[2]!.connections.push({ ref: 'R5', pin: '2' }); // GND
    withDivider.nets.push({
      name: 'DIV_MID',
      kind: 'signal',
      connections: [
        { ref: 'R4', pin: '2' },
        { ref: 'R5', pin: '1' },
      ],
    });
    withDivider.intents.push({
      kind: 'voltage_divider',
      topRef: 'R4',
      bottomRef: 'R5',
      inputNet: 'VBUS',
      midNet: 'DIV_MID',
      groundNet: 'GND',
      expectedRatio: 1000 / 6100,
      tolerancePct: 5,
    });
    expect(validateCircuitAgainstBom(withDivider, bom)).toEqual({
      ok: true,
      issues: [],
    });

    // Negative polarity, decoupling, usbc_cc_pulldown, led_current_limit, voltage_divider
    const badIntents = structuredClone(circuit);
    badIntents.intents.push(
      {
        kind: 'polarity',
        ref: 'D99',
        positivePin: '2',
        negativePin: '1',
      },
      {
        kind: 'polarity',
        ref: 'D1',
        positivePin: '9',
        negativePin: '8',
      },
      {
        kind: 'decoupling',
        targetRef: 'U99',
        powerNet: 'NO_PWR',
        groundNet: 'NO_GND',
        capRefs: ['C99'],
      },
      {
        kind: 'usbc_cc_pulldown',
        connectorRef: 'J99',
        ccPins: ['Z1'],
        resistorRefs: ['R99'],
        targetOhms: 5100,
      },
      {
        kind: 'usbc_cc_pulldown',
        connectorRef: 'J1',
        ccPins: ['Z9'],
        resistorRefs: ['R1'],
        targetOhms: 5100,
      },
      {
        kind: 'led_current_limit',
        ledRef: 'D99',
        resistorRef: 'R99',
        supplyNet: 'MISSING_RAIL',
      },
      {
        kind: 'voltage_divider',
        topRef: 'R98',
        bottomRef: 'R99',
        inputNet: 'NO_IN',
        midNet: 'NO_MID',
        groundNet: 'NO_GND',
        expectedRatio: 0.5,
        tolerancePct: 5,
      },
    );

    const res = validateCircuitAgainstBom(badIntents, bom);
    expect(res.ok).toBe(false);
    expect(res.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining([
        'UNKNOWN_INTENT_REF',
        'UNKNOWN_INTENT_NET',
        'HALLUCINATED_INTENT_PIN',
      ]),
    );
    expect(res.issues.filter((i) => i.code === 'UNKNOWN_INTENT_REF').length).toBeGreaterThanOrEqual(8);
    expect(res.issues.filter((i) => i.code === 'UNKNOWN_INTENT_NET').length).toBeGreaterThanOrEqual(6);
    expect(res.issues.filter((i) => i.code === 'HALLUCINATED_INTENT_PIN').length).toBe(3);
  });

  it('validatePcbAgainstCircuit catches all 8 PCB rule violations', async () => {
    const { circuit, pcb } = await loadBenchFixtures();

    // 1. INVALID_PCB_LAYERS
    const badLayers = structuredClone(pcb);
    badLayers.board.layers = 4;
    expect(
      validatePcbAgainstCircuit(badLayers, circuit).issues.map((i) => i.code),
    ).toContain('INVALID_PCB_LAYERS');

    // 2. UNKNOWN_PCB_COMPONENT
    const badRef = structuredClone(pcb);
    badRef.placements.push({
      strategy: 'absolute',
      ref: 'U99',
      xMm: 10,
      yMm: 10,
      rotationDeg: 0,
      layer: 'top',
    });
    expect(
      validatePcbAgainstCircuit(badRef, circuit).issues.map((i) => i.code),
    ).toContain('UNKNOWN_PCB_COMPONENT');

    // 3. DUPLICATE_PLACEMENT
    const dupPlace = structuredClone(pcb);
    dupPlace.placements.push({
      strategy: 'absolute',
      ref: 'U1',
      xMm: 20,
      yMm: 10,
      rotationDeg: 0,
      layer: 'top',
    });
    expect(
      validatePcbAgainstCircuit(dupPlace, circuit).issues.map((i) => i.code),
    ).toContain('DUPLICATE_PLACEMENT');

    // 4. UNKNOWN_ANCHOR_REF (anchorRef does not exist in circuit.components)
    const unknownAnchor = structuredClone(pcb);
    unknownAnchor.placements = [
      {
        strategy: 'near_component',
        ref: 'R1',
        anchorRef: 'U99',
        dxMm: 2,
        dyMm: 0,
        rotationDeg: 0,
        layer: 'top',
      },
    ];
    expect(
      validatePcbAgainstCircuit(unknownAnchor, circuit).issues.map((i) => i.code),
    ).toContain('UNKNOWN_ANCHOR_REF');

    // 5. UNPLACED_ANCHOR_REF (anchorRef exists in circuit.components, omitted from pcb.placements)
    const unplacedAnchor = structuredClone(pcb);
    unplacedAnchor.placements = [
      {
        strategy: 'near_component',
        ref: 'R1',
        anchorRef: 'U1',
        dxMm: 1,
        dyMm: 0,
        rotationDeg: 0,
        layer: 'top',
      },
    ];
    expect(
      validatePcbAgainstCircuit(unplacedAnchor, circuit).issues.map((i) => i.code),
    ).toContain('UNPLACED_ANCHOR_REF');

    // 6. PLACEMENT_CYCLE (self-cycle, 2-node cycle, and 3-node cycle)
    const cyclePcb = structuredClone(pcb);
    cyclePcb.placements = [
      { strategy: 'near_component', ref: 'R1', anchorRef: 'R2', dxMm: 1, dyMm: 0, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'R2', anchorRef: 'R1', dxMm: -1, dyMm: 0, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'U1', anchorRef: 'U1', dxMm: 0, dyMm: 0, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'C1', anchorRef: 'C2', dxMm: 1, dyMm: 0, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'C2', anchorRef: 'C3', dxMm: 1, dyMm: 0, rotationDeg: 0, layer: 'top' },
      { strategy: 'near_component', ref: 'C3', anchorRef: 'C1', dxMm: -2, dyMm: 0, rotationDeg: 0, layer: 'top' },
    ];
    const cycleRes = validatePcbAgainstCircuit(cyclePcb, circuit);
    expect(cycleRes.issues.map((i) => i.code)).toContain('PLACEMENT_CYCLE');

    // 7 & 8. UNKNOWN_NETCLASS_NET & UNKNOWN_POUR_NET
    const badNets = structuredClone(pcb);
    badNets.netClasses[0]!.nets.push('NO_SUCH_NET');
    badNets.pours[0]!.net = 'MISSING_POUR_NET';
    const netRes = validatePcbAgainstCircuit(badNets, circuit);
    expect(netRes.issues.map((i) => i.code)).toEqual(
      expect.arrayContaining(['UNKNOWN_NETCLASS_NET', 'UNKNOWN_POUR_NET']),
    );
  });
});
