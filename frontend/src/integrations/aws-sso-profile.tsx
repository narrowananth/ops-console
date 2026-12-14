import { AWS_REGIONS } from '@ops-console/shared';
import { useState } from 'react';
import { Button } from '../components/ui/button';
import { Dropdown } from '../components/ui/dropdown';
import { useAddAwsSsoProfile } from '../lib/queries';

const field = 'w-full border border-divider bg-card px-2 py-1.5 font-mono text-[13px] text-text';

const regionOptions = AWS_REGIONS.map((name) => ({ value: name, label: name }));

/**
 * Adds an IAM Identity Center profile from what the AWS access portal shows. A browser signed in to AWS through the
 * portal gets Bad Request from `aws login`; Connect signs this profile in with `aws sso login` instead. `onAdded` gets
 * the new profile's name, for the picker to choose it.
 */
export function AwsSsoProfileForm({
  region,
  disabled,
  onAdded,
}: {
  /** The pane's region, the profile's default region until another is chosen. */
  region: string;
  disabled: boolean;
  onAdded: (profile: string) => void;
}) {
  const add = useAddAwsSsoProfile();
  const [open, setOpen] = useState(false);
  const [profile, setProfile] = useState('sso');
  const [startUrl, setStartUrl] = useState('');
  const [ssoRegion, setSsoRegion] = useState('us-east-1');
  const [accountId, setAccountId] = useState('');
  const [roleName, setRoleName] = useState('');
  const [regionPick, setRegionPick] = useState<string | null>(null);
  const profileRegion = regionPick ?? (region || ssoRegion);
  const ready = [profile, startUrl, accountId, roleName].every((value) => value.trim() !== '');
  if (!open) {
    return (
      <div className="flex flex-col gap-1 text-xs text-neutral-700">
        <span>
          Sign in to AWS through your organization's access portal? <code className="font-mono">aws login</code> answers
          that sign-in with Bad Request. Add the portal's profile, and Connect signs it in with{' '}
          <code className="font-mono">aws sso login</code>.
        </span>
        <Button className="self-start px-2.5 py-1 text-xs" disabled={disabled} onClick={() => setOpen(true)}>
          Add an IAM Identity Center profile…
        </Button>
      </div>
    );
  }
  const text = (label: string, value: string, set: (value: string) => void, placeholder: string) => (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-semibold">{label}</span>
      <input
        spellCheck={false}
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        onChange={(event) => set(event.target.value)}
        className={field}
      />
    </label>
  );
  return (
    <section aria-label="IAM Identity Center profile" className="flex flex-col gap-2 border-t border-line pt-3">
      <p className="m-0 text-xs text-neutral-700">
        Copy these from your AWS access portal: its address, and the account ID and role you open the console with. The
        console adds the profile to your AWS config and changes nothing else there.
      </p>
      {text('Access portal URL', startUrl, setStartUrl, 'https://d-0123456789.awsapps.com/start')}
      <div className="grid grid-cols-2 gap-2">
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-semibold">Portal region</span>
          <Dropdown label="Portal region" value={ssoRegion} options={regionOptions} onChange={setSsoRegion} />
        </div>
        {text('Profile name', profile, setProfile, 'sso')}
        {text('Account ID', accountId, setAccountId, '123456789012')}
        {text('Role', roleName, setRoleName, 'AdministratorAccess')}
      </div>
      <div className="flex flex-col gap-1 text-xs">
        <span className="font-semibold">Profile's default region</span>
        <Dropdown
          label="Profile's default region"
          value={profileRegion}
          options={regionOptions}
          onChange={setRegionPick}
        />
      </div>
      {add.error && (
        <div role="alert" className="text-xs text-accent-700">
          {add.error.message}
        </div>
      )}
      <div className="flex gap-2">
        <Button
          variant="primary"
          disabled={!ready || add.isPending}
          onClick={() =>
            add.mutate(
              {
                profile: profile.trim(),
                start_url: startUrl.trim(),
                sso_region: ssoRegion,
                account_id: accountId.trim(),
                role_name: roleName.trim(),
                region: profileRegion,
              },
              {
                onSuccess: (added) => {
                  setOpen(false);
                  onAdded(added.name);
                },
              },
            )
          }
        >
          Add profile
        </Button>
        <Button onClick={() => setOpen(false)}>Cancel</Button>
      </div>
    </section>
  );
}
