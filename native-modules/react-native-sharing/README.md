# @onekeyfe/react-native-sharing

Outbound native sharing of a caller-owned local file on Android and iOS. See [the behavioral contract](docs/SPEC.md) for supported paths, staged-copy lifetime, permission scope and platform behavior.

```ts
import { shareAsync, isAvailableAsync } from '@onekeyfe/react-native-sharing';

if (await isAvailableAsync()) {
  await shareAsync(filePath, {
    mimeType: 'application/zip',
    UTI: 'public.zip-archive',
    dialogTitle: 'OneKey Logs',
    androidLaunchMode: 'newTask', // Android default
  });
}
```

On Android, `newTask` adds `FLAG_ACTIVITY_NEW_TASK` to the share target. Set `androidLaunchMode: 'currentTask'` to omit the flag and let Android determine the recipient's task placement. The option has no effect on iOS.

The module owns the copy delivered to the share sheet; the caller owns its source file. Eligible staged files are cleaned on module initialization or a later share after 24 hours. The system may evict cached data earlier. Successful handoff does not establish delivery.
