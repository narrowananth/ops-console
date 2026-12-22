import type { PrMergeMethod } from '@ops-console/shared';
import { z } from 'zod';
import { Section } from '../app/page';
import { OPEN_PULL_REQUESTS_KEY } from '../app/web-links';
import { Segmented } from '../components/ui/segmented';
import { Toggle } from '../components/ui/toggle';
import { desktopBridge } from '../lib/desktop';
import { useAgentSettings, usePatchSettings } from '../lib/queries';
import { useStored } from '../lib/remember';
import { DIFF_SETTINGS, useDiffSetting } from '../workspace/diff-settings';
import { DEFAULT_MERGE_METHOD_OPTIONS, REPOSITORY_DEFAULT } from '../workspace/merge-methods';
import { SettingRow, type SettingRowProps } from './setting-row';

const Row = (props: SettingRowProps) => <SettingRow wrap {...props} />;

/**
 * Settings › Diffs & pull requests (T3 Code's): how the Diff panel starts, kept in this browser (the panel's toolbar
 * changes the layout too), and in the Desktop app whether a pull request link opens on its page.
 */
export function DiffsPane() {
  const [layout, setLayout] = useDiffSetting(DIFF_SETTINGS.layout);
  const [wrap, setWrap] = useDiffSetting(DIFF_SETTINGS.wrap);
  const [ignoreWhitespace, setIgnoreWhitespace] = useDiffSetting(DIFF_SETTINGS.ignoreWhitespace);
  const [collapsed, setCollapsed] = useDiffSetting(DIFF_SETTINGS.filesCollapsed);
  const [colors, setColors] = useDiffSetting(DIFF_SETTINGS.colors);
  const [proactive, setProactive] = useDiffSetting(DIFF_SETTINGS.proactive);
  const [openPullRequests, setOpenPullRequests] = useStored(OPEN_PULL_REQUESTS_KEY, z.boolean(), true);
  const webLinks = desktopBridge()?.onWebLink !== undefined;
  const settings = useAgentSettings();
  const patch = usePatchSettings();
  return (
    <div>
      <Section title="Diffs" sub="How the Diff panel beside a Session shows changes.">
        <div className="divide-y divide-line">
          <Row
            setting="diff-layout"
            title="Diff layout"
            text="Show diffs stacked in one column or side by side. The toggle in the diff toolbar changes this too."
          >
            <Segmented
              label="Diff layout"
              hideLabel
              value={layout}
              onChange={setLayout}
              options={[
                { value: 'unified', label: 'Unified' },
                { value: 'split', label: 'Split' },
              ]}
            />
          </Row>
          <Row
            setting="diff-wrap"
            title="Wrap long lines"
            text="Wrap lines wider than the panel. The toolbar's Wrap changes it until the page reloads."
          >
            <Toggle label="Wrap long lines" checked={wrap} onChange={setWrap} />
          </Row>
          <Row
            setting="diff-whitespace"
            title="Hide whitespace changes"
            text="Leave out edits that only change spaces or line ends, by default. The toolbar changes it until the page reloads."
          >
            <Toggle
              label="Hide whitespace changes by default"
              checked={ignoreWhitespace}
              onChange={setIgnoreWhitespace}
            />
          </Row>
          <Row
            setting="diff-file-state"
            title="Default diff file state"
            text="Start with files expanded or collapsed when a diff opens."
          >
            <Segmented
              label="Default diff file state"
              hideLabel
              value={collapsed ? 'collapsed' : 'expanded'}
              onChange={(value) => setCollapsed(value === 'collapsed')}
              options={[
                { value: 'expanded', label: 'Expanded' },
                { value: 'collapsed', label: 'Collapsed' },
              ]}
            />
          </Row>
          <Row setting="diff-colors" title="Diff colors" text="Colors for added and removed lines and their counts.">
            <Segmented
              label="Diff colors"
              hideLabel
              value={colors}
              onChange={setColors}
              options={[
                { value: 'red-green', label: 'Red & green' },
                { value: 'blue-orange', label: 'Blue & orange', title: 'For red-green color blindness' },
              ]}
            />
          </Row>
          <Row
            setting="diff-proactive"
            title="Open Changes proactively"
            text="When a turn ends having changed at least 3 files or 50 lines, open the Diff panel on it, unless you moved the side panel during the turn."
          >
            <Toggle label="Open Changes proactively" checked={proactive} onChange={setProactive} />
          </Row>
        </div>
      </Section>
      <Section title="Pull requests" sub="How Merge starts, and where a pull request link opens.">
        <div className="divide-y divide-line">
          <Row
            setting="merge-method"
            title="Default merge method"
            text="The method Merge starts with on a pull request's page, when the repository allows it. Repository default starts with the one its host lists first. You can pick another there before you merge."
          >
            <Segmented
              label="Default merge method"
              hideLabel
              value={settings.data?.data.merge_method ?? REPOSITORY_DEFAULT}
              onChange={(picked) =>
                patch.mutate({ merge_method: picked === REPOSITORY_DEFAULT ? null : (picked as PrMergeMethod) })
              }
              options={DEFAULT_MERGE_METHOD_OPTIONS}
            />
          </Row>
          {webLinks && (
            <Row
              setting="open-pull-requests"
              title="Open pull requests in Ops Console"
              text="With Ops Console as the default browser (macOS: System Settings › Desktop & Dock), a pull request link of an imported Repo opens on its page; other links open in the Session's Browser panel."
            >
              <Toggle
                label="Open pull requests in Ops Console"
                checked={openPullRequests}
                onChange={setOpenPullRequests}
              />
            </Row>
          )}
        </div>
      </Section>
    </div>
  );
}
