const mockNative = {
  shareAsync: jest.fn(async () => undefined),
  isAvailableAsync: jest.fn(async () => true),
};
const mockCreateHybridObject = jest.fn(() => mockNative);

jest.mock('react-native-nitro-modules', () => ({
  NitroModules: { createHybridObject: mockCreateHybridObject },
}));

const { isAvailableAsync, shareAsync } =
  jest.requireActual<typeof import('../index')>('../index');

test('import is lazy and options pass through unchanged', async () => {
  expect(mockCreateHybridObject).not.toHaveBeenCalled();
  await shareAsync('file:///cache/log%20file.zip', {
    mimeType: 'application/zip',
    UTI: 'public.zip-archive',
    dialogTitle: 'Share',
    androidLaunchMode: 'currentTask',
  });
  expect(mockCreateHybridObject).toHaveBeenCalledWith('ReactNativeSharing');
  expect(mockNative.shareAsync).toHaveBeenCalledWith('file:///cache/log%20file.zip', {
    mimeType: 'application/zip',
    UTI: 'public.zip-archive',
    dialogTitle: 'Share',
    androidLaunchMode: 'currentTask',
  });
  await shareAsync('/cache/file.png', { androidLaunchMode: 'newTask' });
  expect(mockNative.shareAsync).toHaveBeenLastCalledWith('/cache/file.png', {
    androidLaunchMode: 'newTask',
  });
  await shareAsync('/cache/file.png');
  expect(mockNative.shareAsync).toHaveBeenLastCalledWith('/cache/file.png', {});
  expect(await isAvailableAsync()).toBe(true);
  expect(mockCreateHybridObject).toHaveBeenCalledTimes(1);
});

test('native errors are reported without paths and unavailable sharing is false', async () => {
  mockNative.shareAsync.mockRejectedValueOnce(new Error('/private/path'));
  await expect(shareAsync('/private/path')).rejects.toThrow('Unable to share file');
  mockNative.isAvailableAsync.mockRejectedValueOnce(new Error('/private/path'));
  expect(await isAvailableAsync()).toBe(false);
});
