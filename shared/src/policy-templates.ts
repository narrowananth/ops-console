import { AccessMode, AGENT_NAME, Agent } from './agents';
import {
  ACCESS_MODE_LABEL,
  POLICY_PROFILE_DOMAIN,
  type PolicyDocument,
  UpdateMode,
  WINDOWS_POLICY_LISTS,
  WINDOWS_POLICY_SUBKEY,
  WINDOWS_POLICY_VALUES,
} from './managed-policy';
import { RemoteAccessMode, Scope } from './remote-access';

/**
 * Templates an administrator deploys the Managed policy with (docs/specs/mcp-policy.md): ADMX and ADML for Group
 * Policy and Intune, and a macOS configuration profile. `ops-console policy templates` writes them.
 */
export type PolicyTemplates = { admx: string; adml: string; mobileconfig: string };

const NAMESPACE = 'OpsConsole.Policies';
const CATEGORY = 'OpsConsole';

/** What Group Policy Editor shows of one value: its name, its help, and how it is edited. */
type ValuePolicy = {
  value: keyof typeof WINDOWS_POLICY_VALUES;
  title: string;
  help: string;
  /** A list of choices; the rest are a text box, or an on/off policy for boolean values. */
  choices?: readonly { value: string; label: string }[];
};

const VALUE_POLICIES: readonly ValuePolicy[] = [
  {
    value: 'Organization',
    title: 'Organization',
    help: 'Shown as "Managed by <organization>" beside every setting this policy locks. Required whenever another Ops Console policy is set.',
  },
  { value: 'SupportUrl', title: 'Support link', help: 'An https:// or http:// page where people get help.' },
  {
    value: 'Settings',
    title: 'Managed settings',
    help: 'A JSON object of Settings keys or dot paths, each {"value": ..., "locked": true|false}. A locked setting cannot be changed; an unlocked one is only a default.',
  },
  {
    value: 'MaxAccessMode',
    title: 'Access ceiling',
    help: 'The most any Session’s Access mode may allow.',
    choices: Object.values(AccessMode).map((mode) => ({ value: mode, label: ACCESS_MODE_LABEL[mode] })),
  },
  {
    value: 'AgentAccounts',
    title: 'Agent account pins',
    help: 'A JSON object by agent of {"locked": true|false, "program", "launchArgs", "environment": [{"name", "value"}]}.',
  },
  {
    value: 'RequireApproval',
    title: 'Require approval for new devices',
    help: 'Enabled: every device that pairs waits for approval on this machine.',
  },
  {
    value: 'McpClients',
    title: 'Allow outside MCP clients',
    help: 'Disabled: /mcp refuses outside MCP clients and their sign-ins end.',
  },
  {
    value: 'OtlpExport',
    title: 'Allow OTLP export',
    help: 'Disabled: no Trace spans or log lines are exported, whatever the settings or environment say.',
  },
  {
    value: 'WorktreeLayoutCommands',
    title: 'Allow worktree layout commands',
    help: 'Disabled: no Repo’s worktreeLayout commands run, approved or not.',
  },
  {
    value: 'UpdatesMode',
    title: 'Updates',
    help: 'Off: nothing checks for, downloads or installs updates.',
    choices: [
      { value: UpdateMode.Auto, label: 'As the operator sets them' },
      { value: UpdateMode.Off, label: 'Off' },
    ],
  },
  {
    value: 'UpdatesFeedUrl',
    title: 'Update mirror',
    help: 'An https:// mirror with GitHub’s release layout.',
  },
  { value: 'AllowNightly', title: 'Allow Nightly', help: 'Disabled: every install stays on Stable.' },
];

const LIST_POLICIES: Record<
  keyof typeof WINDOWS_POLICY_LISTS,
  { title: string; help: string; label: (name: string) => string }
> = {
  AllowedAgents: {
    title: 'Allowed agents',
    help: 'Only the agents checked run. The others show as unavailable.',
    label: (name) => AGENT_NAME[name as Agent] ?? name,
  },
  RemoteAccessModes: {
    title: 'Remote access modes',
    help: 'Only the modes checked may be turned on. None checked keeps the console on this machine only.',
    label: (name) => (name === RemoteAccessMode.Lan ? 'This network' : 'Tailscale'),
  },
  PairingScopes: {
    title: 'Pairing Scopes',
    help: 'The most Scopes a Pairing code may grant. Read is always granted.',
    label: (name) => name.charAt(0).toUpperCase() + name.slice(1),
  },
};

const xml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function admxPolicy(policy: ValuePolicy): string {
  const field = WINDOWS_POLICY_VALUES[policy.value];
  const head = `    <policy name="${policy.value}" class="Machine" displayName="$(string.${policy.value})" explainText="$(string.${policy.value}_Help)" key="${WINDOWS_POLICY_SUBKEY}"`;
  const parent = `      <parentCategory ref="${CATEGORY}" />\n      <supportedOn ref="SUPPORTED_ANY" />`;
  if (field.type === 'boolean' || field.type === 'true') {
    // A `true` value has no off form: disabled leaves it out, as the policy only ever sets it to true.
    const disabled = field.type === 'boolean' ? '\n      <disabledValue><decimal value="0" /></disabledValue>' : '';
    return `${head} valueName="${policy.value}">\n${parent}\n      <enabledValue><decimal value="1" /></enabledValue>${disabled}\n    </policy>`;
  }
  if (policy.choices) {
    const items = policy.choices
      .map(
        (choice) =>
          `          <item displayName="$(string.${policy.value}_${choice.value})"><value><string>${choice.value}</string></value></item>`,
      )
      .join('\n');
    return `${head} presentation="$(presentation.${policy.value})">\n${parent}\n      <elements>\n        <enum id="${policy.value}" valueName="${policy.value}" required="true">\n${items}\n        </enum>\n      </elements>\n    </policy>`;
  }
  return `${head} presentation="$(presentation.${policy.value})">\n${parent}\n      <elements>\n        <text id="${policy.value}" valueName="${policy.value}" maxLength="32000" />\n      </elements>\n    </policy>`;
}

function admxList(name: keyof typeof WINDOWS_POLICY_LISTS): string {
  const elements = WINDOWS_POLICY_LISTS[name].names
    .map(
      (entry) =>
        `        <boolean id="${name}_${entry}" key="${WINDOWS_POLICY_SUBKEY}\\${name}" valueName="${entry}">\n          <trueValue><decimal value="1" /></trueValue>\n          <falseValue><decimal value="0" /></falseValue>\n        </boolean>`,
    )
    .join('\n');
  return `    <policy name="${name}" class="Machine" displayName="$(string.${name})" explainText="$(string.${name}_Help)" key="${WINDOWS_POLICY_SUBKEY}\\${name}" presentation="$(presentation.${name})">\n      <parentCategory ref="${CATEGORY}" />\n      <supportedOn ref="SUPPORTED_ANY" />\n      <elements>\n${elements}\n      </elements>\n    </policy>`;
}

function admx(): string {
  const lists = Object.keys(WINDOWS_POLICY_LISTS) as (keyof typeof WINDOWS_POLICY_LISTS)[];
  return `<?xml version="1.0" encoding="utf-8"?>
<policyDefinitions xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" revision="1.0" schemaVersion="1.0" xmlns="http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions">
  <policyNamespaces>
    <target prefix="opsconsole" namespace="${NAMESPACE}" />
  </policyNamespaces>
  <resources minRequiredRevision="1.0" />
  <supportedOn>
    <definitions>
      <definition name="SUPPORTED_ANY" displayName="$(string.SUPPORTED_ANY)" />
    </definitions>
  </supportedOn>
  <categories>
    <category name="${CATEGORY}" displayName="$(string.Category)" />
  </categories>
  <policies>
${[...VALUE_POLICIES.map(admxPolicy), ...lists.map(admxList)].join('\n')}
  </policies>
</policyDefinitions>
`;
}

function adml(): string {
  const strings: [string, string][] = [
    ['SUPPORTED_ANY', 'Ops Console 1.3 and later'],
    ['Category', 'Ops Console'],
  ];
  const presentations: string[] = [];
  for (const policy of VALUE_POLICIES) {
    strings.push([policy.value, policy.title], [`${policy.value}_Help`, policy.help]);
    for (const choice of policy.choices ?? []) strings.push([`${policy.value}_${choice.value}`, choice.label]);
    const field = WINDOWS_POLICY_VALUES[policy.value];
    if (field.type === 'boolean' || field.type === 'true') continue;
    const control = policy.choices
      ? `<dropdownList refId="${policy.value}">${xml(policy.title)}</dropdownList>`
      : `<textBox refId="${policy.value}"><label>${xml(policy.title)}</label></textBox>`;
    presentations.push(`      <presentation id="${policy.value}">${control}</presentation>`);
  }
  for (const [name, list] of Object.entries(LIST_POLICIES) as [
    keyof typeof WINDOWS_POLICY_LISTS,
    (typeof LIST_POLICIES)[keyof typeof LIST_POLICIES],
  ][]) {
    strings.push([name, list.title], [`${name}_Help`, list.help]);
    const boxes = WINDOWS_POLICY_LISTS[name].names
      .map((entry) => `<checkBox refId="${name}_${entry}">${xml(list.label(entry))}</checkBox>`)
      .join('');
    presentations.push(`      <presentation id="${name}">${boxes}</presentation>`);
  }
  return `<?xml version="1.0" encoding="utf-8"?>
<policyDefinitionResources xmlns:xsd="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" revision="1.0" schemaVersion="1.0" xmlns="http://schemas.microsoft.com/GroupPolicy/2006/07/PolicyDefinitions">
  <displayName>Ops Console</displayName>
  <description>Ops Console Managed policy</description>
  <resources>
    <stringTable>
${strings.map(([id, text]) => `      <string id="${id}">${xml(text)}</string>`).join('\n')}
    </stringTable>
    <presentationTable>
${presentations.join('\n')}
    </presentationTable>
  </resources>
</policyDefinitionResources>
`;
}

function plistValue(value: unknown, indent: string): string {
  if (typeof value === 'string') return `${indent}<string>${xml(value)}</string>`;
  if (typeof value === 'boolean') return `${indent}<${value} />`;
  if (typeof value === 'number') {
    return Number.isInteger(value) ? `${indent}<integer>${value}</integer>` : `${indent}<real>${value}</real>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `${indent}<array />`;
    return `${indent}<array>\n${value.map((item) => plistValue(item, `${indent}  `)).join('\n')}\n${indent}</array>`;
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, item]) => item !== undefined);
    if (entries.length === 0) return `${indent}<dict />`;
    const body = entries
      .map(([key, item]) => `${indent}  <key>${xml(key)}</key>\n${plistValue(item, `${indent}  `)}`)
      .join('\n');
    return `${indent}<dict>\n${body}\n${indent}</dict>`;
  }
  // JSON null has no plist form; a policy never needs one.
  return `${indent}<string />`;
}

/** A starting policy: the organization, and every switch at the value that changes nothing. */
export const EXAMPLE_POLICY: PolicyDocument = {
  schemaVersion: 1,
  organization: 'Example Corp',
  supportUrl: 'https://help.example.com',
  limits: {
    maxAccessMode: AccessMode.Full,
    agents: { allowed: Object.values(Agent) },
    remoteAccess: { modes: [RemoteAccessMode.Lan, RemoteAccessMode.Tailscale], scopes: Object.values(Scope) },
    mcpClients: true,
    otlpExport: true,
    worktreeLayoutCommands: true,
    updates: { mode: UpdateMode.Auto, allowNightly: true },
  },
};

/**
 * A configuration profile holding `document` as the desktop app's managed preferences. The UUIDs come from the caller,
 * so a profile written again for the same policy can keep them.
 */
export function policyMobileconfig(document: PolicyDocument, uuids: { profile: string; payload: string }): string {
  const payload = {
    PayloadType: POLICY_PROFILE_DOMAIN,
    PayloadVersion: 1,
    PayloadIdentifier: `${POLICY_PROFILE_DOMAIN}.policy`,
    PayloadUUID: uuids.payload,
    PayloadDisplayName: 'Ops Console policy',
    ...document,
  };
  const profile = {
    PayloadType: 'Configuration',
    PayloadVersion: 1,
    PayloadIdentifier: `${POLICY_PROFILE_DOMAIN}.profile`,
    PayloadUUID: uuids.profile,
    PayloadDisplayName: `Ops Console policy (${document.organization})`,
    PayloadOrganization: document.organization,
    PayloadScope: 'System',
    PayloadContent: [payload],
  };
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
${plistValue(profile, '')}
</plist>
`;
}

export function policyTemplates(
  document: PolicyDocument,
  uuids: { profile: string; payload: string },
): PolicyTemplates {
  return { admx: admx(), adml: adml(), mobileconfig: policyMobileconfig(document, uuids) };
}
