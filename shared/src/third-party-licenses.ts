import { z } from 'zod';

/** Where the build puts the list of open-source packages the console ships, beside the web UI. */
export const THIRD_PARTY_LICENSES_PATH = '/third-party-licenses.json';

/** The parts of the console a package ships in. */
export enum LicenseBundle {
  WebUi = 'web-ui',
  Daemon = 'daemon',
  Cli = 'cli',
  Desktop = 'desktop',
}

export const LICENSE_BUNDLE_LABEL: Record<LicenseBundle, string> = {
  [LicenseBundle.WebUi]: 'Web UI',
  [LicenseBundle.Daemon]: 'Daemon',
  [LicenseBundle.Cli]: 'CLI',
  [LicenseBundle.Desktop]: 'Desktop app',
};

const httpUrl = z.url({ protocol: /^https?$/ });

export const thirdPartyLicenseSchema = z.object({
  name: z.string().min(1),
  version: z.string(),
  /** The SPDX expression the package declares, or `UNKNOWN`. */
  license: z.string(),
  bundles: z.array(z.enum(LicenseBundle)).min(1),
  source_url: httpUrl.nullable(),
  /** The package's LICENSE file, or empty when it ships none. */
  notice: z.string(),
});
export type ThirdPartyLicense = z.infer<typeof thirdPartyLicenseSchema>;

export const thirdPartyLicenseManifestSchema = z.object({
  schema_version: z.literal(1),
  generated_at: z.string(),
  entries: z.array(thirdPartyLicenseSchema),
});
export type ThirdPartyLicenseManifest = z.infer<typeof thirdPartyLicenseManifestSchema>;

/** The entries whose name, version or license holds `query`, ignoring case. */
export function filterLicenses(entries: readonly ThirdPartyLicense[], query: string): ThirdPartyLicense[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...entries];
  return entries.filter((entry) =>
    [entry.name, entry.version, entry.license].some((field) => field.toLowerCase().includes(needle)),
  );
}
