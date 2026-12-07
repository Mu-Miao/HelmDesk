import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appRuntime } from '../src/qoder.js';

const repository = fileURLToPath(new URL('../', import.meta.url));
const sdkPackage = JSON.parse(readFileSync(join(repository, 'node_modules/@qodercn-ai/qodercn-agent-sdk/package.json'), 'utf8')) as { version: string };
const declaredPackage = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8')) as { dependencies: Record<string, string> };

function versionTuple(version: string): number[] {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, `Invalid stable SDK version: ${version}`);
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

test('Qoder SDK dependency meets the App worker runtime compatibility floor', () => {
  assert.equal(declaredPackage.dependencies['@qodercn-ai/qodercn-agent-sdk'], sdkPackage.version);
  const [major = 0, minor = 0, patch = 0] = versionTuple(sdkPackage.version);
  assert.ok(major > 1 || (major === 1 && (minor > 0 || (minor === 0 && patch >= 61))), `Qoder SDK ${sdkPackage.version} is older than the required 1.0.61`);
});

test('App worker initializes with the HelmDesk SDK without a model request', { skip: process.platform !== 'darwin' || !existsSync(appRuntime) || process.env.HELMDESK_QODER_HOST_TEST !== '1' }, async () => {
  const directory = mkdtempSync(join(tmpdir(), 'helm-qoder-sdk-'));
  const specPath = join(directory, 'worker.json');
  writeFileSync(specPath, JSON.stringify({ prompt: '', cwd: directory, runtime: appRuntime, model: 'Qwen3.8-Flash', maxTurns: 1, mode: 'probe', allowedFiles: [], quotaOnly: true }));
  try {
    const workerEntry = process.env.HELMDESK_QODER_HOST_ENTRY === 'dist' ? join(repository, 'dist/worker.js') : join(repository, 'src/worker.ts');
    const loader = workerEntry.endsWith('.ts') ? ['--import', 'tsx'] : [];
    const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [...loader, workerEntry, specPath], { cwd: repository, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', chunk => { stdout += chunk; });
      child.stderr.on('data', chunk => { stderr += chunk; });
      const timer = setTimeout(() => {
        try { process.kill(-child.pid!, 'SIGKILL'); } catch { child.kill('SIGKILL'); }
      }, 30_000);
      child.on('error', error => { clearTimeout(timer); reject(error); });
      child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
    });
    assert.equal(result.code, 0, result.stderr || result.stdout);
    const events = result.stdout.split('\n').flatMap(line => {
      try { return [JSON.parse(line) as { type: string; data: Record<string, unknown> }]; } catch { return []; }
    });
    const initialized = events.find(event => event.type === 'initialized');
    assert.ok(initialized, result.stdout || result.stderr);
    assert.equal(initialized.data.sdk, sdkPackage.version);
    assert.ok(!events.some(event => event.type === 'stderr' && String(event.data).includes('SDK worker sessions are no longer supported')));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
