import { accentForeground, accountInitials, type ClaudeAccount } from '@ops-console/shared';

/** The name an Agent account shows by: its Display name, else its label (the sign-in's email). */
export function accountName(account: Pick<ClaudeAccount, 'label' | 'settings'>): string {
  return account.settings.display_name ?? account.label;
}

/**
 * An account's badge: its initials on its Accent colour, as t3code's instance badges. Without a colour it is drawn in
 * the theme's neutral fill. `initials` comes from `siblingInitials` where a list shows one agent's accounts side by side.
 */
export function AccountBadge({
  account,
  initials,
}: {
  account: Pick<ClaudeAccount, 'label' | 'settings'>;
  initials?: string;
}) {
  const name = accountName(account);
  const accent = account.settings.accent_color;
  const text = initials ?? accountInitials(name);
  return (
    <span
      aria-hidden
      title={name}
      data-accent={accent ?? undefined}
      className={`inline-flex size-6 flex-none items-center justify-center rounded-full font-heading text-[10.5px] font-semibold ${
        accent === null ? 'bg-neutral-200 text-neutral-800' : ''
      }`}
      style={accent === null ? undefined : { backgroundColor: accent, color: accentForeground(accent) }}
    >
      {text}
    </span>
  );
}
