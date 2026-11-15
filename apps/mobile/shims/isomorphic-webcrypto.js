// Stand-in for the `isomorphic-webcrypto/src/react-native` package (P1 spike).
//
// Yjs depends on `lib0`, and lib0's React Native build requires that package. It is not installed
// (it needs extra native setup), so Metro is pointed here instead (see metro.config.js). lib0 only
// uses three members: ensureSecure(), subtle, and getRandomValues() (for client ids).
//
// getRandomValues uses expo-crypto when it is available. If it is not (for example in Node tests),
// it falls back to Math.random, which is fine for the spike but NOT secure: do not keep this
// fallback in the product.
/* eslint-disable @typescript-eslint/no-require-imports */

let nativeGetRandomValues = null;
try {
  nativeGetRandomValues = require("expo-crypto").getRandomValues;
} catch {
  nativeGetRandomValues = null;
}

function getRandomValues(array) {
  if (typeof nativeGetRandomValues === "function") return nativeGetRandomValues(array);
  console.warn("isomorphic-webcrypto shim: expo-crypto is not available, using Math.random");
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  return array;
}

module.exports = {
  ensureSecure() {},
  subtle: undefined,
  getRandomValues,
};
