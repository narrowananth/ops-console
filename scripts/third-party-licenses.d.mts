import type { ThirdPartyLicense, ThirdPartyLicenseManifest } from '@ops-console/shared';

export declare const BUNDLE_ROOTS: { bundle: string; dir: string; also?: string[] }[];
export declare function sourceUrl(repository: unknown): string | null;
export declare function collectLicenses(repoRoot: string, roots?: typeof BUNDLE_ROOTS): ThirdPartyLicense[];
export declare function licenseManifest(repoRoot: string, now?: Date): ThirdPartyLicenseManifest;
