import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import {
  EXAMPLE_POLICY,
  policyFromProfile,
  policyTemplates,
  WINDOWS_POLICY_LISTS,
  WINDOWS_POLICY_VALUES,
} from '@ops-console/shared';
import { describe, expect, it } from 'vitest';
import { tempDir } from './helpers';

const UUIDS = { profile: '11111111-1111-4111-8111-111111111111', payload: '22222222-2222-4222-8222-222222222222' };

describe('Policy templates', () => {
  const templates = policyTemplates(EXAMPLE_POLICY, UUIDS);

  it('gives Group Policy a control for every value and list the registry reader takes', () => {
    for (const name of [...Object.keys(WINDOWS_POLICY_VALUES), ...Object.keys(WINDOWS_POLICY_LISTS)]) {
      expect(templates.admx).toContain(`<policy name="${name}"`);
    }
  });

  it('defines in the ADML every string and presentation the ADMX refers to', () => {
    const strings = new Set([...templates.adml.matchAll(/<string id="([^"]+)">/g)].map((match) => match[1]));
    const presentations = new Set([...templates.adml.matchAll(/<presentation id="([^"]+)">/g)].map((m) => m[1]));
    for (const [, id] of templates.admx.matchAll(/\$\(string\.([^)]+)\)/g)) expect(strings).toContain(id);
    for (const [, id] of templates.admx.matchAll(/\$\(presentation\.([^)]+)\)/g)) expect(presentations).toContain(id);
  });

  it('escapes text that would break the XML', () => {
    const profile = policyTemplates({ ...EXAMPLE_POLICY, organization: 'A & B <Corp>' }, UUIDS).mobileconfig;
    expect(profile).toContain('A &amp; B &lt;Corp&gt;');
    expect(profile).not.toContain('A & B');
  });

  it.runIf(process.platform === 'darwin')('writes a profile macOS reads back as the same policy', async () => {
    const file = path.join(await tempDir(), 'policy.mobileconfig');
    await writeFile(file, templates.mobileconfig);
    const lint = spawnSync('/usr/bin/plutil', ['-lint', file], { encoding: 'utf8' });
    expect(lint.status, lint.stdout).toBe(0);
    const json = spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' });
    const payload = (JSON.parse(json.stdout) as { PayloadContent: unknown[] }).PayloadContent[0];
    expect(policyFromProfile(JSON.stringify(payload), file)).toEqual(EXAMPLE_POLICY);
  });
});
