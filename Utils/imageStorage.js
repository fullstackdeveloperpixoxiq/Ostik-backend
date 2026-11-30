const path = require("path");
const { getImageKit } = require("../Config/ImageKit");
const ImageAsset = require("../models/ImageAssetSchema");

// Central image / video storage helpers backed by ImageKit.
//
// Rules every caller relies on:
//  * Upload BEFORE writing to MongoDB. If any file in a batch fails, the files
//    from that batch that did upload are deleted again and the error is thrown,
//    so no record is changed and nothing is orphaned.
//  * Delete old files only AFTER the record has been saved, and never let a
//    failed delete fail the request.
//  * Only files recorded in the ImageAsset registry (i.e. uploaded to ImageKit
//    by this backend) are ever deleted. Legacy Cloudinary URLs are left alone.

const FOLDERS = Object.freeze({
  products: "/ostik/products",
  variants: "/ostik/variants",
  categories: "/ostik/categories",
  banners: "/ostik/banners",
  reviews: "/ostik/reviews",
  users: "/ostik/users",
  videos: "/ostik/videos",
});

const safeFileName = (file) => {
  const original = (file && file.originalname) || "upload";
  const ext = path.extname(original).toLowerCase().replace(/[^.a-z0-9]/g, "");
  const base = path
    .basename(original, path.extname(original))
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return `${base || "upload"}${ext}`;
};

const recordAsset = async (result, folder) => {
  try {
    await ImageAsset.updateOne(
      { url: result.url },
      {
        $set: {
          fileId: result.fileId,
          filePath: result.filePath || "",
          folder,
          fileType: result.fileType || "",
          size: result.size || 0,
        },
      },
      { upsert: true }
    );
  } catch (error) {
    // The file is uploaded and usable; only future deletion is affected.
    console.error("Failed to record ImageKit asset:", result.url, error.message);
  }
};

// Upload one Multer memory file. Returns { url, fileId }.
const uploadFile = async (file, folder) => {
  if (!file || !file.buffer) throw new Error("No file buffer to upload");

  const fileName = safeFileName(file);
  const result = await getImageKit().files.upload({
    // Loaded on first upload: keeps the SDK out of server startup.
    file: await require("@imagekit/nodejs").toFile(file.buffer, fileName, { type: file.mimetype }),
    fileName,
    folder,
    useUniqueFileName: true,
  });

  if (!result || !result.url || !result.fileId) {
    throw new Error("ImageKit upload returned no URL");
  }

  await recordAsset(result, folder);
  return { url: result.url, fileId: result.fileId };
};

// Upload many files; all-or-nothing. Returns the URL array.
const uploadFiles = async (files, folder) => {
  if (!files || files.length === 0) return [];

  const results = await Promise.allSettled(files.map((f) => uploadFile(f, folder)));
  const failed = results.find((r) => r.status === "rejected");

  if (failed) {
    const uploaded = results
      .filter((r) => r.status === "fulfilled")
      .map((r) => r.value.url);
    await deleteFilesByUrl(uploaded);
    throw failed.reason;
  }

  return results.map((r) => r.value.url);
};

const uploadImage = async (file, folder) => (await uploadFile(file, folder)).url;
const uploadImages = uploadFiles;

// Delete one stored file by its URL using its ImageKit fileId.
// Never throws. Returns true when a file was deleted.
const deleteFileByUrl = async (url) => {
  if (!url || typeof url !== "string") return false;

  try {
    const asset = await ImageAsset.findOne({ url }).lean();
    if (!asset) return false; // Legacy Cloudinary or external URL: leave it.

    try {
      await getImageKit().files.delete(asset.fileId);
    } catch (error) {
      // 404 means it is already gone; anything else keeps the registry entry
      // so the delete can be retried later.
      if (error && error.status !== 404) throw error;
    }

    await ImageAsset.deleteOne({ _id: asset._id });
    return true;
  } catch (error) {
    console.error("Failed to delete ImageKit file:", url, error.message);
    return false;
  }
};

const deleteFilesByUrl = async (urls) => {
  const unique = [...new Set((urls || []).filter(Boolean))];
  await Promise.all(unique.map(deleteFileByUrl));
};

// Deletes the URLs that were in `before` but are no longer in `after`.
const deleteRemovedFiles = async (before = [], after = []) => {
  const keep = new Set(after || []);
  await deleteFilesByUrl((before || []).filter((url) => !keep.has(url)));
};

module.exports = {
  FOLDERS,
  uploadFile,
  uploadFiles,
  uploadImage,
  uploadImages,
  deleteFileByUrl,
  deleteFilesByUrl,
  deleteRemovedFiles,
};
