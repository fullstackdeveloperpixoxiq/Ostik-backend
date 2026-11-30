const crypto = require("crypto");

// Lightweight request timing.
//
// - `X-Request-Id` + `Server-Timing: app;dur=<ms>` on every response, so the
//   time spent inside this process can be separated from network / hosting
//   proxy time (DevTools > Network > Timing).
// - One structured log line for slow (>= SLOW_REQUEST_MS) or 5xx requests.
//   Only the route pattern is logged: never query strings, bodies, headers,
//   ids or tokens.
const SLOW_REQUEST_MS = Number(process.env.SLOW_REQUEST_MS) || 500;

const requestTiming = (req, res, next) => {
  const started = performance.now();
  const requestId = crypto.randomUUID();
  const elapsed = () => Math.round((performance.now() - started) * 10) / 10;

  res.setHeader("X-Request-Id", requestId);
  res.setHeader("Timing-Allow-Origin", "*");

  // The duration is only known when the headers are about to be sent.
  const writeHead = res.writeHead;
  res.writeHead = function (...args) {
    if (!res.headersSent) {
      res.setHeader("Server-Timing", `app;dur=${elapsed()}`);
    }
    return writeHead.apply(this, args);
  };

  res.on("finish", () => {
    const ms = elapsed();
    if (ms < SLOW_REQUEST_MS && res.statusCode < 500) return;

    console.log(
      JSON.stringify({
        type: res.statusCode >= 500 ? "failed_request" : "slow_request",
        requestId,
        method: req.method,
        route: req.route ? `${req.baseUrl}${req.route.path}` : "unmatched",
        status: res.statusCode,
        ms,
      })
    );
  });

  next();
};

module.exports = requestTiming;
