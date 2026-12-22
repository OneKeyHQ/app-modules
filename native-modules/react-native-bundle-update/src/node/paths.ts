import path from 'node:path';

export function isSafeVersionComponent(version: unknown): version is string {
  return (
    typeof version === 'string' &&
    version.length > 0 &&
    !version.startsWith('.') &&
    !version.endsWith('.') &&
    !version.includes('..') &&
    /^[A-Za-z0-9._-]+$/.test(version)
  );
}

export function assertSafeBundleVersion(
  version: unknown
): asserts version is string {
  if (!isSafeVersionComponent(version)) {
    throw new Error('Invalid bundle version');
  }
}

export function resolveBundlePath(root: string, name: string): string {
  const resolvedRoot = path.resolve(root);
  const destination = path.resolve(resolvedRoot, name);
  const relative = path.relative(resolvedRoot, destination);
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new Error('Bundle path is outside its directory');
  }
  return destination;
}
