const mongoose = require("mongoose");

// Registry of files stored in ImageKit.
//
// Product, variant, category, banner, review, user and video documents keep
// storing plain URL strings in their existing fields (so API responses and the
// frontends are unchanged). This collection maps each ImageKit URL to its
// ImageKit fileId, which is what deletion requires.
//
// Legacy Cloudinary URLs have no entry here and are never deleted
// automatically.
const imageAssetSchema = new mongoose.Schema(
  {
    url: { type: String, required: true, unique: true },
    fileId: { type: String, required: true, index: true },
    filePath: { type: String, default: "" },
    folder: { type: String, default: "" },
    fileType: { type: String, default: "" },
    size: { type: Number, default: 0 },
    // Set by Scripts/migrateCloudinaryToImageKit.js: the legacy Cloudinary URL
    // this file was copied from (lets the migration resume / skip duplicates).
    sourceUrl: { type: String, index: true, sparse: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model("ImageAsset", imageAssetSchema);
