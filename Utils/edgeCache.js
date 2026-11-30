// Marks a successful, public, near-static response as cacheable by Vercel's
// CDN (used only by the storefront's /edge/* rewrites, see its vercel.json).
// Browsers and other proxies ignore this header. Never use it for prices,
// stock, shipping fees or anything user-specific.
const edgeCache = (res) =>
  res.set("Vercel-CDN-Cache-Control", "max-age=60, stale-while-revalidate=300");

module.exports = edgeCache;
