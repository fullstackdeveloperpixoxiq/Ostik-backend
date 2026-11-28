/*
  Copy legacy Cloudinary images/videos into ImageKit and repoint MongoDB.

  Existing documents may still reference https://res.cloudinary.com/... URLs.
  Those files only move to ImageKit when they are actually downloaded and
  re-uploaded, which is what this script does. Nothing is deleted: not the
  Cloudinary files, not any MongoDB record.

    node Scripts/migrateCloudinaryToImageKit.js            # dry run (default)
    node Scripts/migrateCloudinaryToImageKit.js --apply    # copy + update

  Needs MONGO_URL and the IMAGEKIT_* variables. Cloudinary credentials are NOT
  needed: stored URLs are public delivery URLs (the original files).

  Safe to re-run: each copied file is recorded in the ImageAsset collection
  with its sourceUrl, so a URL is never uploaded twice. A URL that cannot be
  downloaded (e.g. already deleted from Cloudinary) is reported and left as is.
*/
require("dotenv").config();
const path = require("path");
const mongoose = require("mongoose");
const ImageAsset = require("../models/ImageAssetSchema");
const { uploadFile, FOLDERS } = require("../Utils/imageStorage");

const APPLY = process.argv.includes("--apply");
const LEGACY_RE = /^https?:\/\/res\.cloudinary\.com\//i;

// MongoDB collection -> ImageKit folder. Orders, exchanges, returns and chat
// conversations hold copies of product image URLs; they are repointed too.
const COLLECTIONS = {
  products: FOLDERS.products,
  variants: FOLDERS.variants,
  categories: FOLDERS.categories,
  banners: FOLDERS.banners,
  reviews: FOLDERS.reviews,
  users: FOLDERS.users,
  videosections: FOLDERS.videos,
  orders: FOLDERS.products,
  exchanges: FOLDERS.products,
  returns: FOLDERS.products,
  chatconversations: FOLDERS.products,
};

const mapping = new Map(); // cloudinary url -> imagekit url
const failures = [];

// Only descend into plain objects and arrays; ObjectId, Date, Decimal128 and
// other BSON values are kept exactly as they are.
const isPlainObject = (value) =>
  value !== null &&
  typeof value === "object" &&
  Object.getPrototypeOf(value) === Object.prototype;

const collectLegacy = (value, found) => {
  if (typeof value === "string") {
    if (LEGACY_RE.test(value)) found.add(value);
  } else if (Array.isArray(value)) {
    value.forEach((v) => collectLegacy(v, found));
  } else if (isPlainObject(value)) {
    Object.values(value).forEach((v) => collectLegacy(v, found));
  }
};

const replaceLegacy = (value) => {
  if (typeof value === "string") return mapping.get(value) || value;
  if (Array.isArray(value)) return value.map(replaceLegacy);
  if (isPlainObject(value)) {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = replaceLegacy(v);
    return out;
  }
  return value;
};

const copyToImageKit = async (sourceUrl, folder) => {
  if (mapping.has(sourceUrl)) return;

  const existing = await ImageAsset.findOne({ sourceUrl }).lean();
  if (existing) {
    mapping.set(sourceUrl, existing.url);
    return;
  }

  if (!APPLY) return;

  try {
    const response = await fetch(sourceUrl);
    if (!response.ok) throw new Error(`download HTTP ${response.status}`);
    const buffer = Buffer.from(await response.arrayBuffer());
    const originalname = path.basename(new URL(sourceUrl).pathname) || "legacy";

    const { url } = await uploadFile(
      { buffer, originalname, mimetype: response.headers.get("content-type") || undefined },
      folder
    );
    await ImageAsset.updateOne({ url }, { $set: { sourceUrl } });
    mapping.set(sourceUrl, url);
    console.log("  copied", sourceUrl, "->", url);
  } catch (error) {
    failures.push({ sourceUrl, error: error.message });
    console.log("  FAILED", sourceUrl, error.message);
  }
};

const main = async () => {
  if (!process.env.MONGO_URL) throw new Error("MONGO_URL is not set");
  await mongoose.connect(process.env.MONGO_URL);
  const db = mongoose.connection.db;
  console.log(APPLY ? "APPLY mode: copying and updating." : "DRY RUN: nothing will be changed. Use --apply to migrate.");

  const summary = [];

  for (const [name, folder] of Object.entries(COLLECTIONS)) {
    const exists = await db.listCollections({ name }).hasNext();
    if (!exists) continue;

    const collection = db.collection(name);
    let docsWithLegacy = 0;
    let urls = 0;
    let updated = 0;

    for await (const doc of collection.find({})) {
      const found = new Set();
      collectLegacy(doc, found);
      if (found.size === 0) continue;

      docsWithLegacy++;
      urls += found.size;
      for (const url of found) await copyToImageKit(url, folder);

      if (!APPLY) continue;

      // Only rewrite top-level fields that actually changed.
      const $set = {};
      for (const [key, value] of Object.entries(doc)) {
        if (key === "_id") continue;
        const next = replaceLegacy(value);
        if (JSON.stringify(next) !== JSON.stringify(value)) $set[key] = next;
      }
      if (Object.keys($set).length > 0) {
        await collection.updateOne({ _id: doc._id }, { $set });
        updated++;
      }
    }

    summary.push({ collection: name, docsWithLegacyUrls: docsWithLegacy, legacyUrlRefs: urls, docsUpdated: updated });
  }

  console.table(summary);
  console.log(`Unique legacy URLs mapped to ImageKit: ${mapping.size}`);
  if (failures.length) {
    console.log(`Failed (left unchanged, still pointing at Cloudinary): ${failures.length}`);
    failures.forEach((f) => console.log(" -", f.sourceUrl, f.error));
  }

  await mongoose.disconnect();
};

main().catch(async (error) => {
  console.error(error);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
