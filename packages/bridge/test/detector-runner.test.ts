import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  assertFormatValidateResult,
  assertInnerSourceResult,
  assertSupportedMode,
  BridgeError,
  CliRunner,
  compareSemver,
  detectCli,
  evaluateDetectedEditions,
  parseCliEnvelope,
  parseCliVersion,
  resolveOwnerBinary,
  DEFAULT_LCEDA_SYSTEM_OWNER_PATHS,
  type DetectedCandidate,
} from '../src/index.js';

describe('@jlc/bridge detector and runner', () => {
  it('parses JLCEDA Pro and EasyEDA Pro CLI headers and compares semver cleanly', () => {
    const jlc = parseCliVersion('JLCEDA Pro 4.1.123.e61f456f\n\nUsage:\n');
    expect(jlc).toEqual({
      productName: 'JLCEDA Pro',
      version: '4.1.123',
      buildId: 'e61f456f',
    });

    const intl = parseCliVersion('  EasyEDA Pro v4.1.118\nUsage:\n');
    expect(intl).toEqual({
      productName: 'EasyEDA Pro',
      version: '4.1.118',
    });

    expect(parseCliVersion('unrelated output')).toBeNull();
    expect(compareSemver('4.1.123', '4.1.118')).toBe(1);
    expect(compareSemver('4.1.118', '4.1.118')).toBe(0);
    expect(compareSemver('4.1.106', '4.1.118')).toBe(-1);
  });

  it('throws CLI_NOT_FOUND, CLI_AMBIGUOUS_EDITION, and CLI_VERSION_TOO_OLD appropriately', async () => {
    expect(() => evaluateDetectedEditions([])).toThrowError(BridgeError);
    try {
      evaluateDetectedEditions([]);
    } catch (err) {
      expect((err as BridgeError).code).toBe('CLI_NOT_FOUND');
    }

    await expect(
      detectCli({ executablePath: '/nonexistent/path/to/lceda-pro' }),
    ).rejects.toMatchObject({ code: 'CLI_NOT_FOUND' });

    const both: DetectedCandidate[] = [
      {
        edition: 'lceda',
        executable: '/usr/bin/lceda-pro',
        productName: 'JLCEDA Pro',
        version: '4.1.123',
        source: 'path',
      },
      {
        edition: 'easyeda',
        executable: '/usr/bin/easyeda-pro',
        productName: 'EasyEDA Pro',
        version: '4.1.123',
        source: 'path',
      },
    ];

    expect(() => evaluateDetectedEditions(both)).toThrowError(
      expect.objectContaining({ code: 'CLI_AMBIGUOUS_EDITION' }),
    );
    expect(
      evaluateDetectedEditions(both, { preferredEdition: 'easyeda' }).edition,
    ).toBe('easyeda');

    const oldOnly: DetectedCandidate[] = [
      {
        edition: 'lceda',
        executable: '/usr/bin/lceda-pro',
        productName: 'JLCEDA Pro',
        version: '4.1.106',
        source: 'path',
      },
    ];
    expect(() => evaluateDetectedEditions(oldOnly)).toThrowError(
      expect.objectContaining({ code: 'CLI_VERSION_TOO_OLD' }),
    );
  });

  it('assertSupportedMode accepts HALF_OFFLINE/OFFLINE and throws CLI_MODE_UNSUPPORTED for ONLINE', () => {
    expect(assertSupportedMode('half_offline')).toBe('HALF_OFFLINE');
    expect(assertSupportedMode('OFFLINE')).toBe('OFFLINE');
    expect(() => assertSupportedMode('ONLINE')).toThrowError(
      expect.objectContaining({ code: 'CLI_MODE_UNSUPPORTED' }),
    );
    expect(() =>
      assertSupportedMode('OFFLINE', ['HALF_OFFLINE']),
    ).toThrowError(expect.objectContaining({ code: 'CLI_MODE_UNSUPPORTED' }));
  });

  it('isolates Chromium stderr GPU noise and detects RUNNER_INVALID_JSON and CLI_ENVELOPE_ERROR', () => {
    const noisyStderr =
      '[1234:0513/120000:ERROR:viz_main_impl.cc(186)] Exiting GPU process due to errors during initialization';
    const valid = parseCliEnvelope<{ okCount: number }>(
      '{"ok":true,"value":{"okCount":3},"logs":[],"durationMs":7}\n',
      noisyStderr,
      'doctor',
    );
    expect(valid.ok).toBe(true);
    expect(valid.value.okCount).toBe(3);

    expect(() => parseCliEnvelope('', noisyStderr, 'doctor')).toThrowError(
      expect.objectContaining({ code: 'RUNNER_INVALID_JSON' }),
    );
    expect(() =>
      parseCliEnvelope('not-json', noisyStderr, 'invoke'),
    ).toThrowError(expect.objectContaining({ code: 'RUNNER_INVALID_JSON' }));
    expect(() =>
      parseCliEnvelope('{"foo":1}', noisyStderr, 'invoke'),
    ).toThrowError(expect.objectContaining({ code: 'RUNNER_INVALID_JSON' }));

    expect(() =>
      parseCliEnvelope(
        '{"ok":false,"error":{"code":"REQUEST_TIMEOUT","message":"timed out"}}',
        noisyStderr,
        'invoke',
      ),
    ).toThrowError(expect.objectContaining({ code: 'CLI_ENVELOPE_ERROR' }));
  });

  it('throws RUNNER_SPAWN_ERROR when executable is missing or times out', async () => {
    const missingRunner = new CliRunner({
      executable: '/nonexistent-binary-xyz/lceda-pro',
    });
    await expect(missingRunner.execRaw(['doctor'])).rejects.toMatchObject({
      code: 'RUNNER_SPAWN_ERROR',
    });

    const slowRunner = new CliRunner({
      executable: process.execPath,
      defaultTimeoutMs: 100,
    });
    await expect(
      slowRunner.execRaw(['-e', 'setTimeout(() => {}, 5000)']),
    ).rejects.toMatchObject({ code: 'RUNNER_SPAWN_ERROR' });
  });

  it('enforces INNER_SOURCE_ERROR and FORMAT_VALIDATE_FAILED on nested envelopes', () => {
    expect(
      assertInnerSourceResult<{ primitiveId: string }>(
        { ok: true, value: { primitiveId: 'e1' } },
        'SCH_SourcePrimitiveComponent.add',
      ),
    ).toEqual({ primitiveId: 'e1' });

    expect(() =>
      assertInnerSourceResult(
        {
          ok: false,
          error: { code: 'PARAM_INVALID', message: 'Symbol key is reserved' },
        },
        'SCH_SourcePrimitiveComponent.add',
      ),
    ).toThrowError(expect.objectContaining({ code: 'INNER_SOURCE_ERROR' }));

    expect(() =>
      assertInnerSourceResult(null, 'SCH_SourcePin.getGeometry'),
    ).toThrowError(expect.objectContaining({ code: 'INNER_SOURCE_ERROR' }));

    expect(
      assertFormatValidateResult(
        { ok: true, problems: [] },
        '/tmp/sample.esch2',
      ).ok,
    ).toBe(true);

    expect(() =>
      assertFormatValidateResult(
        {
          ok: false,
          problems: [{ severity: 'ERROR', message: 'Missing DOCHEAD' }],
        },
        '/tmp/bad.esch2',
      ),
    ).toThrowError(expect.objectContaining({ code: 'FORMAT_VALIDATE_FAILED' }));
  });

  it('resolveOwnerBinary prefers home install and isolates system-level candidates', () => {
    const fakeHome = mkdtempSync(join(tmpdir(), 'jlc-resolve-owner-'));
    try {
      // Inject empty system candidates so the assertions never leak a host
      // install (e.g. a real /opt/apps/lceda-pro/lceda-pro on the runner).
      expect(resolveOwnerBinary('lceda', fakeHome, [])).toBeUndefined();
      expect(resolveOwnerBinary('easyeda', fakeHome, [])).toBeUndefined();

      const lcedaBin = join(fakeHome, '.local', 'opt', 'lceda-pro', 'lceda-pro');
      mkdirSync(join(fakeHome, '.local', 'opt', 'lceda-pro'), { recursive: true });
      writeFileSync(lcedaBin, '#!/bin/sh\n');
      chmodSync(lcedaBin, 0o755);
      expect(resolveOwnerBinary('lceda', fakeHome, [])).toBe(lcedaBin);

      const easyedaBin = join(fakeHome, '.local', 'opt', 'easyeda-pro', 'easyeda-pro');
      mkdirSync(join(fakeHome, '.local', 'opt', 'easyeda-pro'), { recursive: true });
      writeFileSync(easyedaBin, '#!/bin/sh\n');
      chmodSync(easyedaBin, 0o755);
      expect(resolveOwnerBinary('easyeda', fakeHome, [])).toBe(easyedaBin);

      // Home install absent: falls back to injected system-level candidates,
      // mirroring the /opt/apps/lceda-pro/lceda-pro fallback without touching
      // the host filesystem state.
      const fakeSystemAppsBin = join(fakeHome, 'opt', 'apps', 'lceda-pro', 'lceda-pro');
      mkdirSync(join(fakeHome, 'opt', 'apps', 'lceda-pro'), { recursive: true });
      writeFileSync(fakeSystemAppsBin, '#!/bin/sh\n');
      chmodSync(fakeSystemAppsBin, 0o755);
      expect(
        resolveOwnerBinary('lceda', join(fakeHome, 'missing-home'), [fakeSystemAppsBin]),
      ).toBe(fakeSystemAppsBin);
      expect(DEFAULT_LCEDA_SYSTEM_OWNER_PATHS).toEqual([
        '/opt/lceda-pro/lceda-pro',
        '/opt/apps/lceda-pro/lceda-pro',
      ]);
    } finally {
      rmSync(fakeHome, { recursive: true, force: true });
    }
  });

  it.skipIf(process.platform !== 'linux')(
    'detectCli injects ELECTRON_DISABLE_SANDBOX=1 for --help probes and respects overrides',
    async () => {
      const fakeHome = mkdtempSync(join(tmpdir(), 'jlc-detect-cli-'));
      try {
        const fakeCli = join(fakeHome, 'lceda-pro');
        const sandboxOut = join(fakeHome, 'sandbox.txt');
        writeFileSync(
          fakeCli,
          `#!/bin/sh\necho 'JLCEDA Pro 4.1.126.abcdef'\nif [ -n "$SANDBOX_OUT" ]; then echo "$ELECTRON_DISABLE_SANDBOX" > "$SANDBOX_OUT"; fi\n`,
        );
        chmodSync(fakeCli, 0o755);

        const info = await detectCli({
          executablePath: fakeCli,
          env: { HOME: fakeHome, SANDBOX_OUT: sandboxOut },
        });
        expect(info.version).toBe('4.1.126');
        expect(info.edition).toBe('lceda');
        // On hosts with a real system-level install (e.g. /opt/apps/lceda-pro),
        // ownerExecutable legitimately points at that binary; otherwise it
        // falls back to the probed executable.
        expect(info.ownerExecutable).toBe(resolveOwnerBinary('lceda', fakeHome) ?? fakeCli);
        expect(readFileSync(sandboxOut, 'utf8').trim()).toBe('1');

        const sandboxOverride = join(fakeHome, 'sandbox-override.txt');
        await detectCli({
          executablePath: fakeCli,
          env: {
            HOME: fakeHome,
            SANDBOX_OUT: sandboxOverride,
            ELECTRON_DISABLE_SANDBOX: '0',
          },
        });
        expect(readFileSync(sandboxOverride, 'utf8').trim()).toBe('0');

        // A home install under ~/.local/opt/lceda-pro/lceda-pro is preferred over
        // both the probe executable and any system-level candidate.
        const homeBin = join(fakeHome, '.local', 'opt', 'lceda-pro', 'lceda-pro');
        mkdirSync(join(fakeHome, '.local', 'opt', 'lceda-pro'), { recursive: true });
        writeFileSync(homeBin, '#!/bin/sh\n');
        chmodSync(homeBin, 0o755);
        const homeInfo = await detectCli({
          executablePath: fakeCli,
          env: { HOME: fakeHome },
        });
        expect(homeInfo.ownerExecutable).toBe(homeBin);
      } finally {
        rmSync(fakeHome, { recursive: true, force: true });
      }
    },
  );
});
