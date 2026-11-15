// Metro (the React Native bundler) configuration for the P1 spike.
/* eslint-disable @typescript-eslint/no-require-imports */
const { getDefaultConfig } = require("expo/metro-config");
const path = require("node:path");

const config = getDefaultConfig(__dirname);

// lib0 (used by Yjs) requires `isomorphic-webcrypto/src/react-native` on React Native. That
// package is not installed, so serve a small shim instead.
const webcryptoShim = path.resolve(__dirname, "shims", "isomorphic-webcrypto.js");
const defaultResolveRequest = config.resolver.resolveRequest;

config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === "isomorphic-webcrypto/src/react-native") {
    return { type: "sourceFile", filePath: webcryptoShim };
  }
  return (defaultResolveRequest ?? context.resolveRequest)(context, moduleName, platform);
};

module.exports = config;
