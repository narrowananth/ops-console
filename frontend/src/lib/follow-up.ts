import { FollowUpBehavior } from '@ops-console/shared';
import { z } from 'zod';
import { useStored } from './remember';

/** The browser key of Settings › Chat › Follow-up behaviour. */
export const FOLLOW_UP_KEY = 'follow-up';

/** What Enter does while the agent works, kept per browser as t3code keeps it per client. Steer until one is picked. */
export function useFollowUpBehavior() {
  return useStored(FOLLOW_UP_KEY, z.enum(FollowUpBehavior), FollowUpBehavior.Steer);
}
