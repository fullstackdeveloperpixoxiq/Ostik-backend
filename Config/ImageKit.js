require("dotenv").config();

// ImageKit client (server side only). The private key never leaves the
// backend: it is read from the environment and is never sent to the frontend
// or included in any API response.
//
// The client is created lazily so the server (and the test suite) can boot
// without ImageKit credentials; an upload attempted without them fails with a
// clear error instead of crashing the process at startup.

let client = null;

const getImageKitConfig = () => ({
  publicKey: (process.env.IMAGEKIT_PUBLIC_KEY || "").trim(),
  privateKey: (process.env.IMAGEKIT_PRIVATE_KEY || "").trim(),
  urlEndpoint: (process.env.IMAGEKIT_URL_ENDPOINT || "").trim().replace(/\/+$/, ""),
});

const isImageKitConfigured = () => {
  const { privateKey, urlEndpoint } = getImageKitConfig();
  return Boolean(privateKey && urlEndpoint);
};

const getImageKit = () => {
  if (client) return client;

  const { privateKey } = getImageKitConfig();
  if (!isImageKitConfigured()) {
    throw new Error(
      "ImageKit is not configured. Set IMAGEKIT_PRIVATE_KEY and IMAGEKIT_URL_ENDPOINT."
    );
  }

  // Loaded on first use: keeps the SDK out of server startup.
  const ImageKit = require("@imagekit/nodejs");
  client = new ImageKit({ privateKey });
  return client;
};

// Test hook: lets tests inject a fake client.
const setImageKitClient = (fake) => {
  client = fake;
};

module.exports = {
  getImageKit,
  getImageKitConfig,
  isImageKitConfigured,
  setImageKitClient,
};
