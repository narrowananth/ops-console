import { tool } from '@anthropic-ai/claude-agent-sdk';
import type { Device } from '@ops-console/shared';
import { z } from 'zod';
import { CONSOLE_TOOLS_SERVER, guarded, type ToolResult, text } from './session-tools';

/** What the agent's device tools call. The Devices module provides it, while Agent device access is on. */
export interface DeviceTools {
  /** True while the Device hub and Agent device access are both on. */
  offers(): boolean;
  devices(): Promise<Device[]>;
  act(id: string, input: { action: 'boot' | 'shutdown' }): Promise<Device>;
  openUrl(id: string, url: string): Promise<void>;
  /** A PNG, base64. */
  screenshot(id: string): Promise<string>;
}

/** The device tools as the agent calls them, `mcp__ops-console__<tool>`, which the Action Log records. */
export const DEVICE_TOOL_NAMES = new Set(
  ['list_devices', 'boot_device', 'shutdown_device', 'device_open_url', 'device_screenshot'].map(
    (name) => `mcp__${CONSOLE_TOOLS_SERVER}__${name}`,
  ),
);

const deviceInput = z.object({
  device_id: z.string().trim().min(1).max(200).describe("The device's id from list_devices"),
});
const openUrlInput = deviceInput.extend({
  url: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .describe('The link to open, such as https://example.com or an app scheme such as myapp://path'),
});

/** The device tools of one run: list the simulators and emulators, start and stop them, open a link, take a picture. */
export function deviceTools(devices: DeviceTools, runSignal?: AbortSignal) {
  const guard = (work: () => Promise<ToolResult>, failure: string, extra: unknown) =>
    guarded(work, failure, extra, runSignal);
  return [
    tool(
      'list_devices',
      "Lists the iOS simulators and Android emulators on this machine, and the devices each Device source's last check found, with each one's id, platform, OS and whether it runs. Only this machine's devices can be started, stopped, opened or pictured.",
      {},
      (_args, extra) => guard(async () => text(await devices.devices()), 'The devices could not be listed.', extra),
    ),
    tool(
      'boot_device',
      "Starts a simulator or emulator on this machine and shows it in its window, which the operator watches. Give the device's id from list_devices.",
      deviceInput.shape,
      (args, extra) =>
        guard(
          async () => text(await devices.act(args.device_id, { action: 'boot' })),
          'The device did not start.',
          extra,
        ),
    ),
    tool('shutdown_device', 'Stops a simulator or emulator on this machine.', deviceInput.shape, (args, extra) =>
      guard(
        async () => text(await devices.act(args.device_id, { action: 'shutdown' })),
        'The device did not stop.',
        extra,
      ),
    ),
    tool(
      'device_open_url',
      'Opens a link on a running simulator or emulator on this machine: a web page in its browser, or an app scheme in its app.',
      openUrlInput.shape,
      (args, extra) =>
        guard(
          async () => {
            await devices.openUrl(args.device_id, args.url);
            return text(`Opened ${args.url}.`);
          },
          'The link did not open.',
          extra,
        ),
    ),
    tool(
      'device_screenshot',
      "Takes a picture of a running simulator's or emulator's screen on this machine. It is shown in the conversation and saved nowhere else.",
      deviceInput.shape,
      (args, extra) =>
        guard(
          async () => ({
            content: [
              { type: 'image' as const, data: await devices.screenshot(args.device_id), mimeType: 'image/png' },
            ],
          }),
          'No screenshot.',
          extra,
        ),
    ),
  ];
}
