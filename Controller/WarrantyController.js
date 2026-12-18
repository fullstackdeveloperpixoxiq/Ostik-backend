// Admin warranty tracking, read from Odoo.
//
// Source of truth: Odoo delivery orders. Every unit delivered with a serial
// number is a done, outgoing stock.move.line that has a lot_id (Odoo's
// "Lots & Serial Numbers" must be on, and products tracked "By Unique Serial
// Number"). Warranty starts on the delivery date:
//   warranty end = delivered on + warranty months
//
// Warranty months: ODOO_WARRANTY_MONTHS (default 12) for every product.
// Optional per-product override: set ODOO_WARRANTY_FIELD to the technical
// name of an integer field on the product template, e.g. x_warranty_months.

const { execute, OdooError } = require("../Services/OdooService");
const cache = require("../Utils/memoryCache");

const DEFAULT_MONTHS = Number(process.env.ODOO_WARRANTY_MONTHS) || 12;
const MONTHS_FIELD = (process.env.ODOO_WARRANTY_FIELD || "").trim();
const MAX_RECORDS = Number(process.env.ODOO_WARRANTY_MAX_RECORDS) || 2000;
const CACHE_MS = 60 * 1000;
const EXPIRING_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

// Odoo returns UTC datetimes as "YYYY-MM-DD HH:MM:SS".
const parseOdooDate = (value) =>
  value ? new Date(`${value.replace(" ", "T")}Z`) : null;

const addMonths = (date, months) => {
  const result = new Date(date);
  result.setUTCMonth(result.getUTCMonth() + months);
  return result;
};

const idOf = (many2one) => (Array.isArray(many2one) ? many2one[0] : null);
const nameOf = (many2one) => (Array.isArray(many2one) ? many2one[1] : "");

const readByIds = async (model, ids, fields) => {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await execute(model, "read", [unique], { fields });
  return new Map(rows.map((row) => [row.id, row]));
};

// Warranty months per product.product id.
const loadWarrantyMonths = async (productIds) => {
  const months = new Map();
  if (!MONTHS_FIELD) return months;

  const products = await readByIds("product.product", productIds, ["product_tmpl_id"]);
  const templates = await readByIds(
    "product.template",
    [...products.values()].map((p) => idOf(p.product_tmpl_id)),
    [MONTHS_FIELD]
  );
  for (const [productId, product] of products) {
    const value = Number(templates.get(idOf(product.product_tmpl_id))?.[MONTHS_FIELD]);
    if (value > 0) months.set(productId, value);
  }
  return months;
};

// All delivered serials matching the search text, newest first.
const loadDeliveredSerials = async (search) => {
  const domain = [
    ["lot_id", "!=", false],
    ["state", "=", "done"],
    ["picking_code", "=", "outgoing"],
  ];
  if (search) {
    domain.push(
      "|", "|", "|",
      ["lot_id.name", "ilike", search],
      ["product_id.name", "ilike", search],
      ["picking_id.partner_id.name", "ilike", search],
      ["picking_id.origin", "ilike", search]
    );
  }

  const lines = await execute("stock.move.line", "search_read", [domain], {
    fields: ["lot_id", "product_id", "picking_id", "date"],
    order: "date desc",
    limit: MAX_RECORDS,
  });

  const pickings = await readByIds(
    "stock.picking",
    lines.map((line) => idOf(line.picking_id)),
    ["name", "origin", "partner_id", "date_done"]
  );
  const partners = await readByIds(
    "res.partner",
    [...pickings.values()].map((p) => idOf(p.partner_id)),
    ["name", "phone", "mobile", "email"]
  );
  const months = await loadWarrantyMonths(lines.map((line) => idOf(line.product_id)));

  const now = Date.now();

  return lines.map((line) => {
    const picking = pickings.get(idOf(line.picking_id)) || {};
    const partner = partners.get(idOf(picking.partner_id)) || {};
    const productId = idOf(line.product_id);
    const warrantyMonths = months.get(productId) || DEFAULT_MONTHS;

    const deliveredAt = parseOdooDate(picking.date_done || line.date);
    const warrantyEndsAt = deliveredAt ? addMonths(deliveredAt, warrantyMonths) : null;
    const daysLeft = warrantyEndsAt
      ? Math.ceil((warrantyEndsAt.getTime() - now) / DAY_MS)
      : null;

    let status = "Unknown";
    if (daysLeft !== null) {
      if (daysLeft < 0) status = "Expired";
      else if (daysLeft <= EXPIRING_DAYS) status = "Expiring Soon";
      else status = "In Warranty";
    }

    return {
      id: line.id,
      serial: nameOf(line.lot_id),
      product: nameOf(line.product_id),
      customer: {
        name: partner.name || nameOf(picking.partner_id) || "",
        phone: partner.phone || partner.mobile || "",
        email: partner.email || "",
      },
      deliveryRef: picking.name || nameOf(line.picking_id),
      orderRef: picking.origin || "",
      deliveredAt,
      warrantyMonths,
      warrantyEndsAt,
      daysLeft,
      status,
    };
  });
};

const STATUSES = ["In Warranty", "Expiring Soon", "Expired"];

// GET /api/admin/warranty?search=&status=&page=1&limit=20
const GetWarrantyList = async (req, res) => {
  try {
    const search = String(req.query.search || "").trim().slice(0, 100);
    const status = STATUSES.includes(req.query.status) ? req.query.status : "All";
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);
    const page = Math.max(Number(req.query.page) || 1, 1);

    const records = await cache.wrap(`warranty:${search.toLowerCase()}`, CACHE_MS, () =>
      loadDeliveredSerials(search)
    );

    const counts = { All: records.length };
    for (const s of STATUSES) counts[s] = records.filter((r) => r.status === s).length;

    const filtered = status === "All" ? records : records.filter((r) => r.status === status);
    const start = (page - 1) * limit;

    return res.json({
      serials: filtered.slice(start, start + limit),
      total: filtered.length,
      page,
      limit,
      counts,
      truncated: records.length >= MAX_RECORDS,
    });
  } catch (err) {
    console.error("Warranty list error:", err.message);
    if (err instanceof OdooError) {
      return res.status(err.status).json({ message: err.message });
    }
    return res.status(500).json({ message: "Failed to load warranty data" });
  }
};

module.exports = { GetWarrantyList };
