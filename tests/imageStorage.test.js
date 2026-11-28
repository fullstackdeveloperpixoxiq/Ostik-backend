/*
  ImageKit storage tests: upload/delete helpers and the admin product,
  variant, category and banner image flows. A fake ImageKit client is
  injected, so no network or credentials are needed.

    npm test
*/
const { test, before, after, beforeEach, describe } = require("node:test");
const assert = require("node:assert/strict");

process.env.JWT_SECRET = "test-secret";

const express = require("express");
const mongoose = require("mongoose");
const jwt = require("jsonwebtoken");
const request = require("supertest");
const { MongoMemoryServer } = require("mongodb-memory-server");

const { setImageKitClient } = require("../Config/ImageKit");
const storage = require("../Utils/imageStorage");
const ImageAsset = require("../models/ImageAssetSchema");
const Product = require("../models/ProductSchema");
const Variant = require("../models/VariantSchema");
const Category = require("../models/CategorySchema");
const Banner = require("../models/BannerSchema");

const LEGACY = "https://res.cloudinary.com/demo/image/upload/v1/ostik/products/old.png";

// Fake ImageKit client recording calls.
const fake = {
  uploads: [],
  deleted: [],
  failOn: null, // fileName substring that makes upload fail
  reset() {
    this.uploads = [];
    this.deleted = [];
    this.failOn = null;
  },
  files: {
    upload: async (params) => {
      if (fake.failOn && params.fileName.includes(fake.failOn)) {
        throw new Error("simulated ImageKit failure");
      }
      const n = fake.uploads.length + 1;
      fake.uploads.push(params);
      const filePath = `${params.folder}/${n}-${params.fileName}`;
      return {
        fileId: `fid${n}`,
        url: `https://ik.imagekit.io/test${filePath}`,
        filePath,
        fileType: "image",
        size: 3,
      };
    },
    delete: async (fileId) => {
      fake.deleted.push(fileId);
    },
  },
};

const file = (name) => ({
  originalname: name,
  mimetype: "image/png",
  buffer: Buffer.from("png"),
});

let mongo;
let app;
const adminToken = () =>
  `Bearer ${jwt.sign({ userId: new mongoose.Types.ObjectId().toString(), role: "admin" }, "test-secret")}`;

before(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  setImageKitClient(fake);

  app = express();
  app.use(express.json());
  app.use("/api/product", require("../Routes/ProductRoutes"));
  app.use("/api/variant", require("../Routes/VarientRoutes"));
  app.use("/api/category", require("../Routes/CategoryRoutes"));
  app.use("/api/banner", require("../Routes/BannerRoutes"));
  app.use("/api/video-section", require("../Routes/VideoSectionRoute"));
});

after(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(() => fake.reset());

describe("imageStorage helpers", () => {
  test("uploads into the given folder and records the fileId", async () => {
    const url = await storage.uploadImage(file("My Photo!.PNG"), storage.FOLDERS.products);
    assert.match(url, /^https:\/\/ik\.imagekit\.io\/test\/ostik\/products\//);
    assert.equal(fake.uploads[0].folder, "/ostik/products");
    assert.equal(fake.uploads[0].fileName, "My-Photo.png");
    const asset = await ImageAsset.findOne({ url });
    assert.equal(asset.fileId, "fid1");
  });

  test("a failed batch rolls back the files that did upload", async () => {
    fake.failOn = "bad";
    await assert.rejects(
      storage.uploadImages([file("a.png"), file("bad.png"), file("c.png")], storage.FOLDERS.products)
    );
    assert.equal(fake.deleted.length, fake.uploads.length);
  });

  test("deletes by fileId and never touches legacy Cloudinary URLs", async () => {
    const url = await storage.uploadImage(file("x.png"), storage.FOLDERS.reviews);
    assert.equal(await storage.deleteFileByUrl(LEGACY), false);
    assert.equal(await storage.deleteFileByUrl(url), true);
    assert.deepEqual(fake.deleted, ["fid1"]);
    assert.equal(await ImageAsset.countDocuments({ url }), 0);
  });
});

describe("product image flows", () => {
  test("create, add, remove images; legacy URL is preserved", async () => {
    const category = await Category.create({ name: "Audio", slug: "audio-ik" });

    const created = await request(app)
      .post("/api/product/admin")
      .set("Authorization", adminToken())
      .field("name", "Speaker")
      .field("slug", "speaker-ik")
      .field("description", "d")
      .field("category", String(category._id))
      .attach("images", Buffer.from("a"), "one.png")
      .attach("images", Buffer.from("b"), "two.png");
    assert.equal(created.status, 201);
    const product = created.body.product;
    assert.equal(product.images.length, 2);

    // Simulate a pre-migration image already on the record.
    await Product.updateOne({ _id: product._id }, { $push: { images: LEGACY } });
    fake.reset();

    const [first, second] = product.images;
    const updated = await request(app)
      .put(`/api/product/admin/${product._id}`)
      .set("Authorization", adminToken())
      .field("existingImages", JSON.stringify([first, LEGACY]))
      .attach("images", Buffer.from("c"), "three.png");
    assert.equal(updated.status, 200);
    assert.equal(updated.body.product.images.length, 3);
    assert.equal(updated.body.product.images[0], first);
    assert.equal(updated.body.product.images[1], LEGACY);
    assert.ok(!updated.body.product.images.includes(second));
    assert.equal(fake.deleted.length, 1); // only the removed ImageKit image
  });

  test("a failed upload leaves the product untouched", async () => {
    const category = await Category.create({ name: "C2", slug: "c2-ik" });
    const p = await Product.create({
      name: "Keep", slug: "keep-ik", description: "d", category: category._id,
      images: [LEGACY], status: "approved",
    });
    fake.failOn = "bad";
    const res = await request(app)
      .put(`/api/product/admin/${p._id}`)
      .set("Authorization", adminToken())
      .field("name", "Changed")
      .field("existingImages", JSON.stringify([]))
      .attach("images", Buffer.from("x"), "bad.png");
    assert.equal(res.status, 500);
    const fresh = await Product.findById(p._id).lean();
    assert.equal(fresh.name, "Keep");
    assert.deepEqual(fresh.images, [LEGACY]);
  });
});

describe("variant, category, banner, video", () => {
  test("variant limit is checked before uploading", async () => {
    const category = await Category.create({ name: "C3", slug: "c3-ik" });
    const p = await Product.create({ name: "V", slug: "v-ik", description: "d", category: category._id, images: [LEGACY] });
    const v = await Variant.create({ product: p._id, name: "Black", sku: "IK-1", price: 1, stock: 1, images: [LEGACY, LEGACY + "2", LEGACY + "3", LEGACY + "4"] });
    const res = await request(app)
      .put(`/api/variant/admin/${v._id}`)
      .set("Authorization", adminToken())
      .attach("images", Buffer.from("a"), "a.png")
      .attach("images", Buffer.from("b"), "b.png");
    assert.equal(res.status, 400);
    assert.equal(fake.uploads.length, 0);
  });

  test("category image replace deletes the old ImageKit file", async () => {
    const created = await request(app)
      .post("/api/category/admin")
      .set("Authorization", adminToken())
      .field("name", "Cat")
      .field("slug", "cat-ik")
      .attach("image", Buffer.from("a"), "cat.png");
    assert.equal(created.status, 201);
    assert.equal(fake.uploads[0].folder, "/ostik/categories");

    const res = await request(app)
      .put(`/api/category/admin/${created.body.category._id}`)
      .set("Authorization", adminToken())
      .attach("image", Buffer.from("b"), "cat2.png");
    assert.equal(res.status, 200);
    assert.deepEqual(fake.deleted, ["fid1"]);
  });

  test("banner desktop + mobile upload to /ostik/banners", async () => {
    const res = await request(app)
      .post("/api/banner/admin")
      .set("Authorization", adminToken())
      .field("title", "Sale")
      .attach("image", Buffer.from("a"), "desk.png")
      .attach("mobileImage", Buffer.from("b"), "mob.png");
    assert.equal(res.status, 201);
    assert.ok(res.body.banner.image.includes("/ostik/banners/"));
    assert.ok(res.body.banner.mobileImage.includes("/ostik/banners/"));
    assert.equal(await Banner.countDocuments(), 1);
  });

  test("video section update requires admin auth", async () => {
    const id = new mongoose.Types.ObjectId();
    const res = await request(app).put(`/api/video-section/admin/${id}`);
    assert.equal(res.status, 401);
    const del = await request(app).delete(`/api/video-section/admin/${id}`);
    assert.equal(del.status, 401);
  });
});
