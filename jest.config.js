module.exports = {
  preset: 'react-native',
  transformIgnorePatterns: [
    'node_modules/(?!((jest-)?react-native|@react-native(-community)?)|expo(nent)?|@expo(nent)?/.*|@expo-google-fonts/.*|react-navigation|@react-navigation/.*|@unimodules/.*|unimodules|sentry-expo|native-base|react-native-svg|react-native-gifted-charts|gifted-charts-core)',
  ],
  moduleNameMapper: {
    '\\.(ttf|otf|woff|woff2|eot|svg|png|jpe?g|gif|webp|mp3|mp4|wav|m4a|aac)$':
      '<rootDir>/jest-file-stub.js',
    '^@/(.*)$': '<rootDir>/$1',
  },
  setupFiles: ['<rootDir>/jest-setup.js'],
};
