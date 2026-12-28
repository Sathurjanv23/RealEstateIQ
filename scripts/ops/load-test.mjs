/**
 * Safe, non-destructive HTTP load test runner for local/staging only (REIQ-094).
 * Blocks non-local targets unless --allow-staging is explicitly supplied.
 *
 * Usage:
 *   node scripts/ops/load-test.mjs --url http://127.0.0.1:5000/api/health --requests 50 --concurrency 5
 */

const args = process.argv.slice(2);
const getArg = (flag, fallback) => {
  const idx = args.indexOf(flag);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
};

const targetUrl = getArg('--url', 'http://127.0.0.1:5000/api/health');
const totalRequests = Math.min(Math.max(Number.parseInt(getArg('--requests', '50'), 10) || 50, 1), 1000);
const concurrency = Math.min(Math.max(Number.parseInt(getArg('--concurrency', '5'), 10) || 5, 1), 50);
const allowStaging = args.includes('--allow-staging');

let parsed;
try {
  parsed = new URL(targetUrl);
} catch {
  console.error(`[ERROR] Invalid URL: ${targetUrl}`);
  process.exit(1);
}

const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
if (!isLocal && !allowStaging) {
  console.error(
    '[ABORT] Refusing to load-test a non-local host without explicit --allow-staging. Never stress-test production.'
  );
  process.exit(1);
}

const latencies = [];
let errors = 0;
let completed = 0;
let nextIndex = 0;
const startedAt = performance.now();

async function worker() {
  while (true) {
    const idx = nextIndex++;
    if (idx >= totalRequests) return;
    const reqStart = performance.now();
    try {
      const res = await fetch(targetUrl, { method: 'GET' });
      await res.arrayBuffer();
      if (!res.ok) errors++;
    } catch {
      errors++;
    } finally {
      latencies.push(performance.now() - reqStart);
      completed++;
    }
  }
}

await Promise.all(Array.from({ length: Math.min(concurrency, totalRequests) }, () => worker()));
const totalMs = performance.now() - startedAt;
latencies.sort((a, b) => a - b);

const percentile = (p) => latencies[Math.min(latencies.length - 1, Math.floor((p / 100) * latencies.length))] ?? 0;

console.log(
  JSON.stringify(
    {
      url: targetUrl,
      requests: completed,
      concurrency,
      errors,
      errorRatePct: Number(((errors / completed) * 100).toFixed(2)),
      durationMs: Number(totalMs.toFixed(1)),
      throughputRps: Number(((completed / totalMs) * 1000).toFixed(2)),
      latencyMs: {
        min: Number((latencies[0] ?? 0).toFixed(1)),
        p50: Number(percentile(50).toFixed(1)),
        p95: Number(percentile(95).toFixed(1)),
        p99: Number(percentile(99).toFixed(1)),
        max: Number((latencies[latencies.length - 1] ?? 0).toFixed(1)),
      },
    },
    null,
    2
  )
);

process.exit(errors > 0 ? 1 : 0);
