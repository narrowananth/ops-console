import { Injectable } from '@nestjs/common';
import {
  PR_ACTION_TRIGGER,
  type PrAction,
  SessionKind,
  type SkillCopy,
  SkillKind,
  SkillSource,
  Trigger,
} from '@ops-console/shared';
import { z } from 'zod';
import type { sessions } from '../db/schema';
import { triggerLines } from './trigger-lines';
import { type SkillTrigger, TRIGGER_SKILLS } from './trigger-skills';

type SessionRow = typeof sessions.$inferSelect;

/**
 * The Trigger skill a job copied when it started, as its `skill` column keeps it. An older job may name a Custom Skill,
 * and may hold Helper skills, which no run loads now.
 */
export const copiedSkillSchema = z.object({
  name: z.string(),
  source: z.enum(SkillSource),
  description: z.string(),
  instructions: z.string(),
});

export type CopiedSkill = z.infer<typeof copiedSkillSchema>;

export const parseCopiedSkill = (json: string | null): CopiedSkill | null =>
  json === null ? null : copiedSkillSchema.parse(JSON.parse(json));

/** The skills a run loads from a copy: its Trigger skill alone. */
export function skillCopies(copied: CopiedSkill): SkillCopy[] {
  return [
    {
      id: copied.name,
      kind: copied.source === SkillSource.Builtin ? SkillKind.Builtin : SkillKind.Custom,
      name: copied.name,
      description: copied.description,
      instructions: copied.instructions,
    },
  ];
}

/** What a run in a Session reads at each turn: the console's lines for its Trigger, and the skills it may load. */
export type SessionRun = { lines: string | null; skills: SkillCopy[] };

/** The Trigger skill each Trigger runs, and what a run in a Session loads. */
@Injectable()
export class TriggersService {
  /** What a job or a Round copies when it starts: the console's own Trigger skill. */
  copyFor(trigger: SkillTrigger): CopiedSkill {
    return { ...TRIGGER_SKILLS[trigger], source: SkillSource.Builtin };
  }

  /**
   * The console's lines and the skills of a run in this Session, read at each turn. A PR Session's turns, its Rounds and
   * the operator's steering between them, run the Trigger skill of its Round's button, `prAction`; a pull request reply Session loads no skill;
   * any other Session, an Alert's included, takes Session messages and loads no skill of its own: it sees every skill.
   * A `devtools` Session has no Trigger: its own instructions cover Connections and PROD.
   */
  forSession(session: SessionRow, prAction: PrAction | null): SessionRun {
    if (prAction !== null) {
      const trigger = PR_ACTION_TRIGGER[prAction] as SkillTrigger;
      return { lines: triggerLines(trigger), skills: skillCopies(this.copyFor(trigger)) };
    }
    if (session.kind === SessionKind.PrReview) return { lines: triggerLines(Trigger.ThreadReply), skills: [] };
    if (session.kind === SessionKind.Devtools) return { lines: null, skills: [] };
    return { lines: triggerLines(Trigger.SessionMessage), skills: [] };
  }
}
