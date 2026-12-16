module.exports = {
  presets: ['@react-native/babel-preset'],
  plugins: [
    [
      'module-resolver',
      {
        alias: {
          '@onekeyfe/react-native-privacy-chain': './src/index',
        },
      },
    ],
  ],
};
