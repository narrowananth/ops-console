import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { appendSsoProfile, awsConfigFile } from '../src/connectors/aws-sso-profile';

const PORTAL = {
  profile: 'portal',
  start_url: 'https://d-0123456789.awsapps.com/start',
  sso_region: 'us-east-1',
  account_id: '123456789012',
  role_name: 'AdministratorAccess',
  region: 'eu-north-1',
};

describe('an Identity Center profile in the AWS config', () => {
  it('reads AWS_CONFIG_FILE when set, expanding ~ and $VAR as the CLI does, else ~/.aws/config', () => {
    expect(awsConfigFile({ AWS_CONFIG_FILE: '/tmp/aws.conf' }, '/Users/operator')).toBe('/tmp/aws.conf');
    // The default is joined with the OS's own separator, as the AWS CLI finds it.
    expect(awsConfigFile({}, '/Users/operator')).toBe(path.join('/Users/operator', '.aws', 'config'));
    expect(awsConfigFile({ AWS_CONFIG_FILE: '~/.aws/work' }, '/Users/operator')).toBe('/Users/operator/.aws/work');
    expect(awsConfigFile({ AWS_CONFIG_FILE: '$CFG/aws', CFG: '/etc/ops' }, '/Users/operator')).toBe('/etc/ops/aws');
  });

  it('appends an sso-session and the profile naming it, leaving what was there, and refuses either name taken', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'aws-config-'));
    const file = path.join(dir, '.aws', 'config');
    await appendSsoProfile(file, { ...PORTAL, profile: 'first' });
    await writeFile(file, `${await readFile(file, 'utf8')}[default]\nlogin_session = arn:aws:iam::123456789012:root`);
    await appendSsoProfile(file, PORTAL);
    const text = await readFile(file, 'utf8');
    expect(text).toContain('[default]\nlogin_session = arn:aws:iam::123456789012:root\n\n[sso-session portal]\n');
    expect(text).toContain(
      [
        '[sso-session portal]',
        'sso_start_url = https://d-0123456789.awsapps.com/start',
        'sso_region = us-east-1',
        'sso_registration_scopes = sso:account:access',
        '',
        '[profile portal]',
        'sso_session = portal',
        'sso_account_id = 123456789012',
        'sso_role_name = AdministratorAccess',
        'region = eu-north-1',
        '',
      ].join('\n'),
    );
    await expect(appendSsoProfile(file, PORTAL)).rejects.toMatchObject({ status: 409, code: 'duplicate' });
    await expect(appendSsoProfile(file, { ...PORTAL, profile: 'default' })).rejects.toMatchObject({ status: 409 });
    expect(await readFile(file, 'utf8')).toBe(text);
  });
});
