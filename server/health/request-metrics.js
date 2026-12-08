const WINDOW_MS = 15 * 60 * 1000
const MAX_SAMPLES = 5000

let samples = []

function prune(now) {
  const cutoff = now - WINDOW_MS
  let index = 0
  while (index < samples.length && samples[index].at < cutoff) index += 1
  if (index > 0) samples = samples.slice(index)
  if (samples.length > MAX_SAMPLES) {
    samples = samples.slice(samples.length - MAX_SAMPLES)
  }
}

export function recordRequestMetric({ durationMs, statusCode }) {
  const now = Date.now()
  samples.push({
    at: now,
    durationMs: Number.isFinite(durationMs) ? Math.max(durationMs, 0) : 0,
    statusCode,
  })
  prune(now)
}

function percentile(sorted, fraction) {
  if (sorted.length === 0) return null
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(fraction * sorted.length) - 1),
  )
  return sorted[index]
}

export function requestMetricsSnapshot() {
  const now = Date.now()
  prune(now)
  const durations = samples.map((sample) => sample.durationMs).sort((a, b) => a - b)
  const errorCount = samples.filter((sample) => sample.statusCode >= 500).length
  const totalDuration = durations.reduce((sum, value) => sum + value, 0)

  return {
    windowMinutes: WINDOW_MS / 60000,
    sampleCount: durations.length,
    averageMs: durations.length
      ? Math.round((totalDuration / durations.length) * 10) / 10
      : null,
    p50Ms: round(percentile(durations, 0.5)),
    p95Ms: round(percentile(durations, 0.95)),
    p99Ms: round(percentile(durations, 0.99)),
    maxMs: round(durations.at(-1) ?? null),
    errorRatePct: durations.length
      ? Math.round((errorCount / durations.length) * 10000) / 100
      : null,
  }
}

function round(value) {
  return value === null ? null : Math.round(value * 10) / 10
}
