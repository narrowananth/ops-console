import { z } from 'zod';

/** `PATCH /settings` key `agent_runtime`: how runs recover from limits and suggest a next message. */
export const agentRuntimeSettingSchema = z.object({
  /** A run every account's usage limit stopped starts again a minute after the reset (Resume at reset). */
  auto_resume_limited: z.boolean(),
});

export type AgentRuntimeSetting = z.infer<typeof agentRuntimeSettingSchema>;

export const AGENT_RUNTIME_SETTING = 'agent_runtime';

export const AGENT_RUNTIME_DEFAULTS: AgentRuntimeSetting = {
  auto_resume_limited: true,
};
