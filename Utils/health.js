const fs = require("fs");
const { monitorEventLoopDelay } = require("perf_hooks");
const mongoose = require("mongoose");

// The histogram records the timer interval itself, so it is subtracted below.
const RESOLUTION_MS = 50;
const loopDelay = monitorEventLoopDelay({ resolution: RESOLUTION_MS });
loopDelay.enable();

// CPU quota and throttling as seen by the container (cgroup v2, Linux only).
// A steadily growing throttledPeriods means the instance hits its CPU limit.
const readCgroup = () => {
  try {
    const stat = Object.fromEntries(
      fs
        .readFileSync("/sys/fs/cgroup/cpu.stat", "utf8")
        .trim()
        .split("\n")
        .map((line) => line.split(" "))
    );
    const [quota, period] = fs
      .readFileSync("/sys/fs/cgroup/cpu.max", "utf8")
      .trim()
      .split(" ");

    return {
      cpuLimit: quota === "max" ? null : Number(quota) / Number(period),
      periods: Number(stat.nr_periods),
      throttledPeriods: Number(stat.nr_throttled),
      throttledMs: Math.round(Number(stat.throttled_usec) / 1000),
    };
  } catch {
    return null;
  }
};

const PING_TTL_MS = 5000;
let lastPing = { at: 0, promise: null };

// At most one ping every 5s however often /health is called, and never longer
// than 3s.
const dbPing = () => {
  if (mongoose.connection.readyState !== 1) return Promise.resolve(null);
  if (Date.now() - lastPing.at < PING_TTL_MS) return lastPing.promise;

  const started = performance.now();
  const ping = mongoose.connection.db
    .command({ ping: 1 })
    .then(() => Math.round(performance.now() - started))
    .catch(() => null);
  const timeout = new Promise((resolve) => setTimeout(resolve, 3000, null).unref());

  lastPing = { at: Date.now(), promise: Promise.race([ping, timeout]) };
  return lastPing.promise;
};

// Operational numbers only: no configuration, hosts or secrets.
const healthHandler = async (req, res) => {
  const pingMs = await dbPing();
  const toMs = (ns) => Math.max(0, Math.round(ns / 1e6) - RESOLUTION_MS);

  res.set("Cache-Control", "no-store");
  res.status(200).json({
    status: "ok",
    uptimeSeconds: Math.round(process.uptime()),
    rssMb: Math.round(process.memoryUsage().rss / 1048576),
    eventLoopDelayMs: {
      p50: toMs(loopDelay.percentile(50)),
      p99: toMs(loopDelay.percentile(99)),
    },
    cpu: readCgroup(),
    db: { connected: mongoose.connection.readyState === 1, pingMs },
  });
};

module.exports = { healthHandler };
