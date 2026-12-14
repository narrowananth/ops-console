import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { type AwsSsoProfile, ErrorCode } from '@ops-console/shared';
import { ApiError } from '../common/errors';

/**
 * The AWS CLI's config file: `AWS_CONFIG_FILE` when set, with `~` and `$VAR` expanded as the CLI expands them, else
 * `~/.aws/config`.
 */
export function awsConfigFile(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const set = env.AWS_CONFIG_FILE?.trim();
  if (!set) return path.join(home, '.aws', 'config');
  return set
    .replace(/^~(?=$|\/)/, home)
    .replace(/\$(?:\{(\w+)\}|(\w+))/g, (whole, braced: string | undefined, bare: string | undefined) => {
      const value = env[braced ?? bare ?? ''];
      return value === undefined ? whole : value;
    });
}

/** The section header the AWS CLI reads for a profile: `[default]`, or `[profile <name>]`. */
const profileHeader = (name: string) => (name === 'default' ? '[default]' : `[profile ${name}]`);
const sessionHeader = (name: string) => `[sso-session ${name}]`;

/**
 * The text appended for an IAM Identity Center profile: an sso-session of the profile's name, which `aws sso login`
 * signs in and refreshes, and the profile naming it with its account, role and region. Every value is checked by
 * `awsSsoProfileSchema`, so none holds a line break or a bracket.
 */
export function ssoProfileText(input: AwsSsoProfile): string {
  return [
    '',
    sessionHeader(input.profile),
    `sso_start_url = ${input.start_url}`,
    `sso_region = ${input.sso_region}`,
    'sso_registration_scopes = sso:account:access',
    '',
    profileHeader(input.profile),
    `sso_session = ${input.profile}`,
    `sso_account_id = ${input.account_id}`,
    `sso_role_name = ${input.role_name}`,
    `region = ${input.region}`,
    '',
  ].join('\n');
}

/**
 * Appends the profile to the AWS config, leaving what is there as it is. Throws 409 `duplicate` when the file already
 * has the profile or an sso-session of its name.
 */
export async function appendSsoProfile(file: string, input: AwsSsoProfile): Promise<void> {
  let text = '';
  try {
    text = await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  const headers = new Set(text.split('\n').map((line) => line.trim().replace(/\s+/g, ' ')));
  for (const header of [profileHeader(input.profile), sessionHeader(input.profile)]) {
    if (headers.has(header)) {
      throw new ApiError(409, ErrorCode.Duplicate, `The AWS config already has ${header}: choose another profile name`);
    }
  }
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  // A file that does not end in a line break would run the new header into its last line.
  const lead = text === '' || text.endsWith('\n') ? '' : '\n';
  await appendFile(file, `${lead}${ssoProfileText(input)}`, { mode: 0o600 });
}
