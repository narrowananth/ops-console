import { AWS_MCP_REGIONS, AWS_REGIONS } from '@ops-console/shared';
import { useState } from 'react';
import { z } from 'zod';
import { Dropdown } from '../components/ui/dropdown';
import { Toggle } from '../components/ui/toggle';
import { useAwsProfiles } from '../lib/queries';
import { ascending } from '../lib/sort';
import { AwsSsoProfileForm } from './aws-sso-profile';
import { profileOrder } from './log-groups';
import { ChoiceCard, type ConnectPane, SignInStep } from './sign-in-step';

const savedSchema = z.object({
  profile: z.string().catch(''),
  server_region: z.string().catch(''),
  region: z.string().catch(''),
  allow_writes: z.boolean().catch(true),
});

/** The server's region for calls in `region`: the same one when AWS's MCP Server runs there, else `us-east-1`. */
const serverRegionFor = (region: string): string => AWS_MCP_REGIONS.find((one) => one === region) ?? AWS_MCP_REGIONS[0];

/**
 * AWS's one step: the AWS profile Sessions sign with, the AWS MCP Server's region, the default region its calls act in,
 * and whether Sessions may change AWS. Connect signs the profile in when it needs it, as CloudWatch logs does.
 */
export function AwsStep({ connector, pending, cancelling, onConnect, onCancel }: ConnectPane) {
  const saved = savedSchema.parse(connector.config);
  const profiles = useAwsProfiles();
  const [profilePick, setProfilePick] = useState<string | null>(null);
  const [regionPick, setRegionPick] = useState<string | null>(null);
  const [serverPick, setServerPick] = useState<string | null>(null);
  const [writesPick, setWritesPick] = useState<boolean | null>(null);
  const found = profileOrder(profiles.data ?? []);
  const profile = profilePick ?? (saved.profile || found[0]?.name || '');
  const kept = profile === saved.profile;
  // A profile with a region of its own brings it; the regions the Connector kept stay while its profile does.
  const region =
    regionPick ??
    (kept && saved.region !== '' ? saved.region : (found.find((one) => one.name === profile)?.region ?? ''));
  const serverRegion =
    serverPick ??
    (kept && regionPick === null && saved.server_region !== '' ? saved.server_region : serverRegionFor(region));
  const allowWrites = writesPick ?? saved.allow_writes;
  const regions = ascending(
    AWS_REGIONS.includes(region as (typeof AWS_REGIONS)[number]) || region === ''
      ? AWS_REGIONS
      : [...AWS_REGIONS, region],
    (name) => name,
  );
  const waiting = connector.sign_in !== null;
  return (
    <>
      <ChoiceCard label="AWS profile and regions">
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-semibold" title="The AWS CLI profile Connect signs in and Sessions reach AWS with.">
            AWS profile
          </span>
          {profiles.isPending && (
            <p role="status" className="m-0 text-neutral-700">
              Reading profiles…
            </p>
          )}
          {profiles.isError && (
            <p role="alert" className="m-0 text-accent-700">
              {profiles.error.message}
            </p>
          )}
          {profiles.isSuccess && found.length === 0 && (
            <p className="m-0 text-neutral-700">
              No AWS profile on this machine. Create one with <code className="font-mono">aws configure sso</code> or{' '}
              <code className="font-mono">aws login</code>, then come back.
            </p>
          )}
          {found.length > 0 && (
            <Dropdown
              label="AWS profile"
              value={profile}
              disabled={waiting}
              options={found.map((one) => ({ value: one.name, label: one.name, description: one.region ?? undefined }))}
              onChange={(name) => {
                setProfilePick(name);
                setRegionPick(null);
                setServerPick(null);
              }}
            />
          )}
        </div>
        <AwsSsoProfileForm
          region={region}
          disabled={waiting}
          onAdded={(name) => {
            setProfilePick(name);
            setRegionPick(null);
            setServerPick(null);
          }}
        />
        <div className="grid grid-cols-2 gap-2">
          <div className="flex flex-col gap-1 text-xs">
            <span className="font-semibold" title="Where AWS's MCP Server runs. It runs in eight regions.">
              AWS MCP Server region
            </span>
            <Dropdown
              label="AWS MCP Server region"
              value={serverRegion}
              disabled={waiting}
              options={ascending([...AWS_MCP_REGIONS], (name) => name).map((name) => ({ value: name, label: name }))}
              onChange={setServerPick}
            />
          </div>
          <div className="flex flex-col gap-1 text-xs">
            <span className="font-semibold" title="The region the server's calls act in, unless a call names another.">
              Default region for AWS calls
            </span>
            <Dropdown
              label="Default region for AWS calls"
              value={region}
              disabled={waiting}
              options={[
                ...(region === '' ? [{ value: '', label: 'Choose a region' }] : []),
                ...regions.map((name) => ({ value: name, label: name })),
              ]}
              onChange={(name) => {
                setRegionPick(name);
                setServerPick(null);
              }}
            />
          </div>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <span className="min-w-0 flex-1 font-semibold">Let Sessions change AWS</span>
          <Toggle label="Let Sessions change AWS" checked={allowWrites} disabled={waiting} onChange={setWritesPick} />
        </div>
        <p className="m-0 text-xs text-neutral-700">
          CloudWatch logs is a separate Connector, with its own profile and region.
        </p>
      </ChoiceCard>
      <SignInStep
        connector={connector}
        pending={pending}
        cancelling={cancelling}
        onConnect={() => onConnect({ profile, server_region: serverRegion, region, allow_writes: allowWrites })}
        onCancel={onCancel}
        blocked={
          profiles.isPending
            ? 'Reading the AWS profiles'
            : profile === ''
              ? 'Create an AWS profile first'
              : region === ''
                ? 'Choose the region first'
                : undefined
        }
      />
    </>
  );
}
