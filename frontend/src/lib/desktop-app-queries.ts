import { type DesktopAppAction, desktopAppSchema } from '@ops-console/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

/**
 * The Desktop app on the console's machine as it last reported, or null with none reporting. `desktop_app.changed`
 * keeps it current.
 */
export function useDesktopApp(enabled = true) {
  return useQuery({
    queryKey: queryKeys.desktopApp,
    queryFn: () => apiGet('/desktop-app', z.object({ data: desktopAppSchema.nullable() })).then((body) => body.data),
    enabled,
  });
}

/** Asks that Desktop app to check, download or install its update; it does so on its next report. */
export function useRequestDesktopApp() {
  return useMutation({
    mutationFn: (action: DesktopAppAction) =>
      apiSend('POST', '/desktop-app/requests', { action }, z.object({ data: z.object({ action: z.string() }) })),
  });
}
