// Minimal Odoo JSON-RPC client (backend only).
// Credentials come from env and never reach the browser:
//   ODOO_URL       e.g. https://yourcompany.odoo.com
//   ODOO_DB        database name
//   ODOO_USERNAME  login of the Odoo user the API acts as
//   ODOO_API_KEY   that user's API key (Odoo: Preferences > Account Security)
// The Odoo user only needs read access to Inventory.

const TIMEOUT_MS = Number(process.env.ODOO_TIMEOUT_MS) || 15000;

class OdooError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.name = "OdooError";
    this.status = status;
  }
}

const getConfig = () => {
  const url = (process.env.ODOO_URL || "").replace(/\/+$/, "");
  const db = process.env.ODOO_DB || "";
  const username = process.env.ODOO_USERNAME || "";
  const apiKey = process.env.ODOO_API_KEY || "";
  return { url, db, username, apiKey };
};

const isConfigured = () => {
  const { url, db, username, apiKey } = getConfig();
  return Boolean(url && db && username && apiKey);
};

let requestId = 0;

const rpc = async (service, method, args) => {
  const { url } = getConfig();
  let response;
  try {
    response = await fetch(`${url}/jsonrpc`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "call",
        params: { service, method, args },
        id: ++requestId,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    const timedOut = err?.name === "TimeoutError";
    throw new OdooError(
      timedOut ? "Odoo did not respond in time" : "Could not reach Odoo",
      504
    );
  }

  if (!response.ok) {
    throw new OdooError(`Odoo returned HTTP ${response.status}`);
  }

  const body = await response.json();
  if (body.error) {
    // Odoo puts the useful text in error.data.message.
    const detail = body.error.data?.message || body.error.message;
    throw new OdooError(`Odoo error: ${detail}`);
  }
  return body.result;
};

// uid is stable for a user, so authenticate once and reuse it.
let cachedUid = null;

const authenticate = async () => {
  if (cachedUid) return cachedUid;
  const { db, username, apiKey } = getConfig();
  const uid = await rpc("common", "authenticate", [db, username, apiKey, {}]);
  if (!uid) {
    throw new OdooError("Odoo login failed: check ODOO_USERNAME and ODOO_API_KEY", 502);
  }
  cachedUid = uid;
  return uid;
};

// Call any model method, e.g. execute("stock.lot", "search_read", [domain], { fields }).
const execute = async (model, method, args = [], kwargs = {}) => {
  if (!isConfigured()) {
    throw new OdooError("Odoo is not configured on the server", 503);
  }
  const { db, apiKey } = getConfig();
  const uid = await authenticate();
  try {
    return await rpc("object", "execute_kw", [db, uid, apiKey, model, method, args, kwargs]);
  } catch (err) {
    // A revoked key or changed user invalidates the cached uid.
    if (/access denied|session/i.test(err.message)) cachedUid = null;
    throw err;
  }
};

module.exports = { execute, isConfigured, OdooError };
