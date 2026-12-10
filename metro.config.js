const { getDefaultConfig } = require('expo/metro-config');

const config = getDefaultConfig(__dirname);

// expo-sqlite 在 Web 平台通过 wa-sqlite 的 WASM 文件工作，需要按静态资源处理。
// iOS / Android 原生端不使用这条路径，不受影响。
config.resolver.assetExts.push('wasm');

module.exports = config;
