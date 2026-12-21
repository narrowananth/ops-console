import { z } from 'zod';

/** A Session group as the inbox reads it (docs/specs/session-groups.md). Its Sessions name it by `group_id`. */
export const sessionGroupSchema = z.object({
  id: z.string(),
  name: z.string(),
  /** An emoji or a short mark; null for none. */
  icon: z.string().nullable(),
  /** Where it lists among groups, lowest first. */
  position: z.number(),
  created_at: z.string(),
  /** Its Sessions that are not archived. */
  sessions: z.number().int(),
  /** Its Sessions that are neither settled nor archived: a group with none is hidden from Add to group. */
  open: z.number().int(),
});

export type SessionGroup = z.infer<typeof sessionGroupSchema>;

/** The `session_groups` setting: groups on or off for this console, as t3code's Labs switch per machine. */
export const sessionGroupsSettingSchema = z.object({ enabled: z.boolean() });
export type SessionGroupsSetting = z.infer<typeof sessionGroupsSettingSchema>;
export const SESSION_GROUPS_DEFAULTS: SessionGroupsSetting = { enabled: true };

const groupName = z.string().trim().min(1).max(80);
const groupIcon = z.string().trim().min(1).max(16).nullable();

/**
 * `PUT /sessions/:id/group`: into a group by id, or by name. A name joins the listed group of that name (one with an
 * open Session), else makes a new group. `after_id` places it after another Session of the group (null: first).
 */
export const joinGroupSchema = z.union([
  z.strictObject({ group_id: z.string().min(1), after_id: z.string().min(1).nullable().optional() }),
  z.strictObject({ name: groupName, icon: groupIcon.optional() }),
]);
export type JoinGroup = z.infer<typeof joinGroupSchema>;

/** `POST /session-groups`: a new group, with the Sessions that join it first. */
export const createSessionGroupSchema = z.strictObject({
  name: groupName,
  icon: groupIcon.optional(),
  session_ids: z.array(z.string().min(1)).max(500).default([]),
});
export type CreateSessionGroup = z.input<typeof createSessionGroupSchema>;

/** `PATCH /session-groups/:id`: Edit group, or the group moved among groups (`after_id`, null: first). */
export const patchSessionGroupSchema = z
  .strictObject({
    name: groupName.optional(),
    icon: groupIcon.optional(),
    after_id: z.string().min(1).nullable().optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), 'nothing to change');
export type PatchSessionGroup = z.infer<typeof patchSessionGroupSchema>;
