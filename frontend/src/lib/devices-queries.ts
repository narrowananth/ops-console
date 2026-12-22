import {
  type DeviceAction,
  type DeviceSourceInput,
  type DevicesSetting,
  deviceSchema,
  deviceSourceSchema,
  devicesSettingSchema,
  devicesViewSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';

const DEVICES = ['devices'] as const;

/** Settings › Devices: the switches, this machine's tools and devices, and the Device sources. */
export function useDevices() {
  return useQuery({
    queryKey: DEVICES,
    queryFn: () => apiGet('/devices', z.object({ data: devicesViewSchema })).then((body) => body.data),
    retry: false,
  });
}

/** Reads the tool versions again, then the page. */
export function useCheckDeviceTools() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => apiGet('/devices?fresh=true', z.object({ data: devicesViewSchema })).then((body) => body.data),
    onSuccess: (view) => client.setQueryData(DEVICES, view),
  });
}

export function useDevicesSetting() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<DevicesSetting>) =>
      apiSend('PATCH', '/devices/settings', patch, z.object({ data: devicesSettingSchema })),
    onSettled: () => void client.invalidateQueries({ queryKey: DEVICES }),
  });
}

export function useDeviceAction() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, action }: { id: string } & DeviceAction) =>
      apiSend('POST', `/devices/local/${encodeURIComponent(id)}/actions`, { action }, z.object({ data: deviceSchema })),
    onSettled: () => void client.invalidateQueries({ queryKey: DEVICES }),
  });
}

/** Adds a source (no `id`) or saves one; the daemon checks it before it answers. */
export function useSaveDeviceSource() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ id, input }: { id: string | null; input: DeviceSourceInput }) =>
      id === null
        ? apiSend('POST', '/devices/sources', input, z.object({ data: deviceSourceSchema }))
        : apiSend('PUT', `/devices/sources/${encodeURIComponent(id)}`, input, z.object({ data: deviceSourceSchema })),
    onSettled: () => void client.invalidateQueries({ queryKey: DEVICES }),
  });
}

export function useRemoveDeviceSource() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/devices/sources/${encodeURIComponent(id)}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: DEVICES }),
  });
}

/** Checks one source, or every source with no id. */
export function useCheckDeviceSources() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string | null) =>
      id === null
        ? apiSend('POST', '/devices/sources/checks', undefined, z.unknown())
        : apiSend('POST', `/devices/sources/${encodeURIComponent(id)}/check`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: DEVICES }),
  });
}
