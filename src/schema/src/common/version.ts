import release from '../../../../package.json' with { type: 'json' };

export type AppVersion = `${number}.${number}.${number}`;

function parseAppVersion(version: string): AppVersion {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid package version: ${version}`);
  return version as AppVersion;
}

export const APP_VERSION: AppVersion = parseAppVersion(release.version);

export function storageKeyFor(domain: string): string {
  return `leyline-${domain}-${APP_VERSION}`;
}
