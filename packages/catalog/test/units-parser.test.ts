import { describe, expect, it } from 'vitest';
import {
  parseCapacitanceFarads,
  parseCurrentAmps,
  parseDeviceDescriptionSpecs,
  parseInductanceHenrys,
  parsePinCount,
  parsePitchMm,
  parsePowerWatts,
  parseResistanceOhms,
  parseTolerancePct,
  parseVoltageVolts,
  stripMpnPackagingSuffix,
} from '../src/index.js';

describe('parseResistanceOhms', () => {
  it('treats lowercase m as milliohms (P08 regression: 100mΩ -> 0.1)', () => {
    expect(parseResistanceOhms('100mΩ')).toBe(0.1);
    expect(parseResistanceOhms('30mΩ')).toBe(0.03);
    expect(parseResistanceOhms('50mR')).toBe(0.05);
    expect(parseResistanceOhms('10mΩ')).toBe(0.01);
  });

  it('treats uppercase M as megaohms', () => {
    expect(parseResistanceOhms('10MΩ')).toBe(10_000_000);
    expect(parseResistanceOhms('2.7MΩ')).toBe(2_700_000);
    expect(parseResistanceOhms('1M')).toBe(1_000_000);
    expect(parseResistanceOhms('1MΩ')).toBe(1_000_000);
    expect(parseResistanceOhms('MOhm')).toBeUndefined();
  });

  it('parses kilo and plain ohm units', () => {
    expect(parseResistanceOhms('5.1k')).toBe(5100);
    expect(parseResistanceOhms('1.2kΩ')).toBe(1200);
    expect(parseResistanceOhms('4.7K')).toBe(4700);
    expect(parseResistanceOhms('10k')).toBe(10_000);
    expect(parseResistanceOhms('0.1Ω')).toBe(0.1);
    expect(parseResistanceOhms('120R')).toBe(120);
    expect(parseResistanceOhms('220Ω')).toBe(220);
    expect(parseResistanceOhms('30.1Ω')).toBe(30.1);
    expect(parseResistanceOhms('100Ohm')).toBe(100);
    expect(parseResistanceOhms('100ohm')).toBe(100);
  });

  it('parses infix notation', () => {
    expect(parseResistanceOhms('2R2')).toBe(2.2);
    expect(parseResistanceOhms('0R1')).toBe(0.1);
    expect(parseResistanceOhms('R100')).toBe(0.1);
    expect(parseResistanceOhms('R03')).toBe(0.03);
    expect(parseResistanceOhms('R030')).toBe(0.03);
    expect(parseResistanceOhms('5k1')).toBe(5100);
    expect(parseResistanceOhms('4K7')).toBe(4700);
    expect(parseResistanceOhms('1M5')).toBe(1_500_000);
    expect(parseResistanceOhms('3R3')).toBe(3.3);
  });

  it('never matches passive package codes', () => {
    for (const code of ['0201', '0402', '0603', '0805', '1206', '2512', '0603WAF100F']) {
      expect(parseResistanceOhms(code)).toBeUndefined();
    }
  });

  it('never matches unrelated SI quantities or part prefixes', () => {
    const falsePositives = [
      '100mA',
      '250mW',
      '500mV',
      '100mm',
      '100MHz',
      '10Mbps',
      '16MB',
      '100mF',
      '100mH',
      '100m',
      '10m',
      'CH32V003',
      'ME6211',
      '1N5819',
      '1N5819A',
      'SMAJ24A',
      'T52A',
      'LM358R',
      'INA219BIDCNR',
      'MAX485ESA+T',
      'SP3485EN-L/TR',
      '0805 1/4W',
    ];
    for (const text of falsePositives) {
      expect(parseResistanceOhms(text)).toBeUndefined();
    }
  });

  it('extracts resistance from a Chinese lceda-pro KV description', () => {
    expect(parseResistanceOhms('电阻类型:厚膜电阻;阻值:30.1Ω;精度:±1%;功率:250mW;工作电压:150V;')).toBe(
      30.1,
    );
  });
});

describe('parseCapacitanceFarads', () => {
  it('parses pF/nF/uF/mF (case-insensitive units)', () => {
    expect(parseCapacitanceFarads('100nF')).toBe(1e-7);
    expect(parseCapacitanceFarads('10uF')).toBe(1e-5);
    expect(parseCapacitanceFarads('22µF')).toBe(2.2e-5);
    expect(parseCapacitanceFarads('100pF')).toBe(1e-10);
    expect(parseCapacitanceFarads('470pF')).toBe(4.7e-10);
    expect(parseCapacitanceFarads('1mF')).toBe(1e-3);
    expect(parseCapacitanceFarads('100mF')).toBe(0.1);
    expect(parseCapacitanceFarads('10NF')).toBe(1e-8);
  });

  it('never matches resistances, inductances or part prefixes', () => {
    for (const text of ['10uH', '100mH', '30.1Ω', '100mm', 'CH32V003', 'ME6211', '1N5819']) {
      expect(parseCapacitanceFarads(text)).toBeUndefined();
    }
  });
});

describe('parseInductanceHenrys', () => {
  it('parses nH/uH/mH (case-insensitive units)', () => {
    expect(parseInductanceHenrys('10uH')).toBe(1e-5);
    expect(parseInductanceHenrys('22μH')).toBe(2.2e-5);
    expect(parseInductanceHenrys('47uH')).toBe(4.7e-5);
    expect(parseInductanceHenrys('100nH')).toBe(1e-7);
    expect(parseInductanceHenrys('4.7mH')).toBe(4.7e-3);
    expect(parseInductanceHenrys('100mH')).toBe(0.1);
  });

  it('never matches capacitances, voltages or part prefixes', () => {
    for (const text of ['10uF', '100mF', '24V', 'CH32V003', 'ME6211', '1N5819']) {
      expect(parseInductanceHenrys(text)).toBeUndefined();
    }
  });
});

describe('parsePowerWatts', () => {
  it('parses fractional wattages', () => {
    expect(parsePowerWatts('1/16W')).toBe(0.0625);
    expect(parsePowerWatts('1/10W')).toBe(0.1);
    expect(parsePowerWatts('1/8W')).toBe(0.125);
    expect(parsePowerWatts('1/4W')).toBe(0.25);
    expect(parsePowerWatts('1/2W')).toBe(0.5);
    expect(parsePowerWatts('3/4W')).toBe(0.75);
  });

  it('parses milliwatts and plain watts', () => {
    expect(parsePowerWatts('250mW')).toBe(0.25);
    expect(parsePowerWatts('500mW')).toBe(0.5);
    expect(parsePowerWatts('63mW')).toBe(0.063);
    expect(parsePowerWatts('100mW')).toBe(0.1);
    expect(parsePowerWatts('0.5W')).toBe(0.5);
    expect(parsePowerWatts('1W')).toBe(1);
    expect(parsePowerWatts('2W')).toBe(2);
  });

  it('never matches W inside part names or unrelated quantities', () => {
    for (const text of [
      'SWPA6045S100MT',
      'WROOM',
      'WS2812',
      'CH32V003',
      '100mH',
      '100mA',
      '250mΩ',
      '1/4',
    ]) {
      expect(parsePowerWatts(text)).toBeUndefined();
    }
  });
});

describe('parseVoltageVolts', () => {
  it('parses mV/kV/V', () => {
    expect(parseVoltageVolts('500mV')).toBe(0.5);
    expect(parseVoltageVolts('5kV')).toBe(5000);
    expect(parseVoltageVolts('24V')).toBe(24);
    expect(parseVoltageVolts('150V')).toBe(150);
  });

  it('returns the maximum voltage for rating ranges', () => {
    // Documented behavior: "4.5V~40V" -> 40 (conservative worst-case rating).
    expect(parseVoltageVolts('4.5V~40V')).toBe(40);
    expect(parseVoltageVolts('额定电压 4.5V~40V')).toBe(40);
    expect(parseVoltageVolts('5V转3.3V')).toBe(5);
  });

  it('never matches part prefixes', () => {
    for (const text of ['CH32V003', 'ME6211', '1N5819', 'SMAJ24A']) {
      expect(parseVoltageVolts(text)).toBeUndefined();
    }
  });

  it('extracts Vrwm-style ratings', () => {
    expect(parseVoltageVolts('反向截止电压(Vrwm):24V')).toBe(24);
  });
});

describe('parseCurrentAmps', () => {
  it('parses uA/mA/A', () => {
    expect(parseCurrentAmps('2.45A')).toBe(2.45);
    expect(parseCurrentAmps('500mA')).toBe(0.5);
    expect(parseCurrentAmps('1A')).toBe(1);
    expect(parseCurrentAmps('100uA')).toBe(1e-4);
    expect(parseCurrentAmps('22µA')).toBe(2.2e-5);
    expect(parseCurrentAmps('额定电流:2.45A;饱和电流(Isat):3.5A')).toBe(2.45);
  });

  it('never matches part suffixes such as 1N5819A / SMAJ24A / T52A', () => {
    for (const text of ['1N5819A', 'SMAJ24A', 'T52A', 'CH32V003', 'ME6211', 'WS2812A']) {
      expect(parseCurrentAmps(text)).toBeUndefined();
    }
  });
});

describe('parseTolerancePct', () => {
  it('parses ±% and plain % tolerances', () => {
    expect(parseTolerancePct('±1%')).toBe(1);
    expect(parseTolerancePct('±5%')).toBe(5);
    expect(parseTolerancePct('±20%')).toBe(20);
    expect(parseTolerancePct('1%')).toBe(1);
    expect(parseTolerancePct('±0.5%')).toBe(0.5);
    expect(parseTolerancePct('精度:±1%')).toBe(1);
  });
});

describe('parsePinCount', () => {
  it('parses matrix forms', () => {
    expect(parsePinCount('1x3')).toBe(3);
    expect(parsePinCount('1*4')).toBe(4);
    expect(parsePinCount('2x4')).toBe(8);
    expect(parsePinCount('HDR-2.54-1x3')).toBe(3);
    expect(parsePinCount('2*2p')).toBe(4);
    expect(parsePinCount('1x40')).toBe(40);
    expect(parsePinCount('10x40')).toBe(400);
  });

  it('parses suffix forms', () => {
    expect(parsePinCount('16P')).toBe(16);
    expect(parsePinCount('16PIN')).toBe(16);
    expect(parsePinCount('6P')).toBe(6);
    expect(parsePinCount('3位')).toBe(3);
    expect(parsePinCount('4针')).toBe(4);
    expect(parsePinCount('3脚')).toBe(3);
  });

  it('never matches dimensions or pitch notation', () => {
    for (const text of [
      '5.0x5.0mm',
      'L5.0-W5.0',
      '2.54mm',
      '20x50',
      '11x5',
      'P=2.54',
      'P2.54',
      'CH32V003',
      'ME6211',
    ]) {
      expect(parsePinCount(text)).toBeUndefined();
    }
  });

  it('parses 2.54mm 1x4P as 4 pins via the matrix form', () => {
    expect(parsePinCount('2.54mm 1x4P')).toBe(4);
  });
});

describe('parsePitchMm', () => {
  it('parses P=, P-prefixed and bare mm pitches', () => {
    expect(parsePitchMm('P=2.54mm')).toBe(2.54);
    expect(parsePitchMm('P2.54')).toBe(2.54);
    expect(parsePitchMm('2.54mm')).toBe(2.54);
    expect(parsePitchMm('P=5.08mm')).toBe(5.08);
    expect(parsePitchMm('P1.27')).toBe(1.27);
    expect(parsePitchMm('间距:2.54mm')).toBe(2.54);
  });

  it('never matches part numbers', () => {
    for (const text of ['CH32V003', 'MP1584EN-LF-Z', 'INA219BIDCNR']) {
      expect(parsePitchMm(text)).toBeUndefined();
    }
  });

  it('parses P=2.54 16PIN pitch-first text as 2.54mm', () => {
    expect(parsePitchMm('P=2.54 16PIN')).toBe(2.54);
  });
});

describe('parseDeviceDescriptionSpecs', () => {
  it('parses lceda-pro Chinese KV resistor descriptions', () => {
    const specs = parseDeviceDescriptionSpecs(
      '电阻类型:厚膜电阻;阻值:30.1Ω;精度:±1%;功率:250mW;工作电压:150V;',
    );
    expect(specs.ohms).toBe(30.1);
    expect(specs.tolerancePct).toBe(1);
    expect(specs.powerW).toBe(0.25);
    expect(specs.voltageV).toBe(150);
    expect(specs.capacitanceF).toBeUndefined();
    expect(specs.currentA).toBeUndefined();
  });

  it('parses lceda-pro Chinese KV inductor descriptions', () => {
    const specs = parseDeviceDescriptionSpecs('电感值:10uH;额定电流:2.45A;饱和电流(Isat):3.5A;');
    expect(specs.inductanceH).toBe(1e-5);
    expect(specs.currentA).toBe(2.45);
  });

  it('parses lceda-pro Chinese KV connector descriptions', () => {
    const specs = parseDeviceDescriptionSpecs('插孔结构:1x4P;间距:2.54mm;');
    expect(specs.pins).toBe(4);
    expect(specs.pitchMm).toBe(2.54);
  });

  it('parses lceda-pro Chinese KV TVS descriptions', () => {
    const specs = parseDeviceDescriptionSpecs('反向截止电压(Vrwm):24V;');
    expect(specs.voltageV).toBe(24);
  });

  it('parses CDFER JSON attributes objects', () => {
    const specs = parseDeviceDescriptionSpecs(
      '',
      undefined,
      JSON.stringify({
        Resistance: '100mΩ',
        'Power(Watts)': '500mW',
        Capacitance: '10uF',
        'Voltage Rating': '25V',
        Tolerance: '±10%',
        Inductance: '10uH',
        'Current Rating': '2.45A',
        'Voltage - DC Reverse(Vr)': '40V',
        'Voltage - Clamping (Max) @ Ipp': '38.9V',
        'Number of Pins': '4',
      }),
    );
    expect(specs.ohms).toBe(0.1);
    expect(specs.powerW).toBe(0.5);
    expect(specs.capacitanceF).toBe(1e-5);
    expect(specs.voltageV).toBe(25); // first key wins ("Voltage Rating")
    expect(specs.tolerancePct).toBe(10);
    expect(specs.inductanceH).toBe(1e-5);
    expect(specs.currentA).toBe(2.45);
    expect(specs.pins).toBe(4);
  });

  it('falls back to free-text scanning of English descriptions', () => {
    const specs = parseDeviceDescriptionSpecs('Resistor 10kOhm 1/4W');
    expect(specs.ohms).toBe(10_000);
    expect(specs.powerW).toBe(0.25);
  });

  it('falls back to otherProperty string values', () => {
    const specs = parseDeviceDescriptionSpecs('', { desc: 'Cap 10uF 25V', ignore: 42 });
    expect(specs.capacitanceF).toBe(1e-5);
    expect(specs.voltageV).toBe(25);
  });

  it('combines description KV with JSON attributes', () => {
    const specs = parseDeviceDescriptionSpecs('阻值:10kΩ', undefined, JSON.stringify({ 'Power(Watts)': '1W' }));
    expect(specs.ohms).toBe(10_000);
    expect(specs.powerW).toBe(1);
  });

  it('ignores malformed attributes JSON and returns empty specs for empty input', () => {
    expect(parseDeviceDescriptionSpecs('', undefined, '{not json')).toEqual({});
    expect(parseDeviceDescriptionSpecs('')).toEqual({});
  });
});

describe('stripMpnPackagingSuffix', () => {
  it('strips packaging suffixes into descending-specificity search stems', () => {
    expect(stripMpnPackagingSuffix('MAX485ESA+T')).toEqual(['MAX485ESA+T', 'MAX485ESA', 'MAX485']);
    expect(stripMpnPackagingSuffix('SP3485EN-L/TR')).toEqual(['SP3485EN-L/TR', 'SP3485EN', 'SP3485']);
    expect(stripMpnPackagingSuffix('SP3485ENR')).toEqual(['SP3485ENR', 'SP3485EN', 'SP3485']);
    expect(stripMpnPackagingSuffix('MP1584EN-LF-Z')).toEqual(['MP1584EN-LF-Z', 'MP1584EN', 'MP1584']);
    expect(stripMpnPackagingSuffix('SMAJ24CAHE3_A/I')).toEqual([
      'SMAJ24CAHE3_A/I',
      'SMAJ24CA',
      'SMAJ24',
    ]);
    expect(stripMpnPackagingSuffix('SMAJ24CA')).toEqual(['SMAJ24CA', 'SMAJ24']);
    expect(stripMpnPackagingSuffix('INA219BIDCNR')).toEqual([
      'INA219BIDCNR',
      'INA219BIDCN',
      'INA219',
    ]);
  });

  it('returns stable stems for package-only and plain part numbers', () => {
    expect(stripMpnPackagingSuffix('BC547')).toEqual(['BC547']);
    expect(stripMpnPackagingSuffix('STM32F103C8T7')).toEqual(['STM32F103C8T7', 'STM32F103']);
    expect(stripMpnPackagingSuffix('LM358R')).toEqual(['LM358R', 'LM358']);
    expect(stripMpnPackagingSuffix('')).toEqual([]);
  });
});
