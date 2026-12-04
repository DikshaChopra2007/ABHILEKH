'use strict';
// T-STORE-16: runs the whole suite N times (fresh buckets each run) and samples
// container memory throughout. Usage: PROVIDER=seaweedfs node src/run-all.js 3
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileP = promisify(execFile);
const { getConfig } = require('./config');

const cfg = getConfig();
const runs = Number(process.argv[2] || 3);
const env = { ...process.env, PROVIDER: cfg.provider };
const ROOT = path.join(__dirname, '..');
const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';

const mem = { samples: 0, peakMiB: 0, idleMiB: null, series: [] };
// Asynchronous so it keeps sampling while the test processes run.
async function sample() {
  try {
    const { stdout } = await execFileP('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', cfg.container]);
    const m = /([\d.]+)\s*(KiB|MiB|GiB)/.exec(stdout);
    if (!m) return null;
    const v = Number(m[1]) * { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[m[2]];
    mem.samples++; mem.peakMiB = Math.max(mem.peakMiB, v); mem.series.push(Math.round(v));
    return v;
  } catch { return null; }
}
function runProc(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { cwd: ROOT, env, shell: process.platform === 'win32' && cmd === npx });
    let stdout = ''; let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (status) => resolve({ status, stdout, stderr }));
  });
}
(async () => {
mem.idleMiB = await sample();
let busy = false;
const timer = setInterval(async () => { if (busy) return; busy = true; await sample(); busy = false; }, 2000);

const summary = [];
for (let i = 1; i <= runs; i++) {
  const setup = await runProc('node', ['src/setup.js']);
  process.stdout.write(setup.stdout + setup.stderr);
  if (setup.status !== 0) { summary.push({ run: i, setup: 'failed' }); continue; }
  const runId = JSON.parse(fs.readFileSync(cfg.runFile, 'utf8')).runId;
  const out = path.join(cfg.runtimeDir, `${cfg.provider}-${runId}-jest.json`);
  // Order matters: conformance, then restart/kill, then restore (restore reads all versions).
  const r = await runProc(npx, ['jest', '--runInBand', '--json', `--outputFile=${out}`,
    '--runTestsByPath', 'test/conformance.test.js', 'test/resilience.test.js', 'test/restore.test.js']);
  const res = JSON.parse(fs.readFileSync(out, 'utf8'));
  const failed = res.testResults.flatMap((f) => f.assertionResults.filter((a) => a.status !== 'passed').map((a) => a.fullName));
  summary.push({ run: i, runId, passed: res.numPassedTests, failed: res.numFailedTests, total: res.numTotalTests, failedTests: failed });
  console.log(`run ${i}/${runs} ${runId}: ${res.numPassedTests}/${res.numTotalTests} passed${failed.length ? ' — FAILED: ' + failed.join(' | ') : ''}`);
  if (r.status !== 0 && !failed.length) console.log(r.stderr.slice(-2000));
}
clearInterval(timer);
await sample();
const result = { provider: cfg.provider, at: new Date().toISOString(), memory: mem, runs: summary };
fs.writeFileSync(path.join(cfg.runtimeDir, `${cfg.provider}-summary.json`), JSON.stringify(result, null, 2));
console.log(JSON.stringify({ memory: mem }, null, 0));
})();
