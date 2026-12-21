import { FollowUpBehavior } from '@ops-console/shared';
import { z } from 'zod';
import { useStored } from './remember';

/** What Enter does while the agent works, kept per browser as t3code keeps it per client. Steer until one is picked. */
export function useFollowUpBehavior() {
  return useStored('follow-up', z.enum(FollowUpBehavior), FollowUpBehavior.Steer);
}
