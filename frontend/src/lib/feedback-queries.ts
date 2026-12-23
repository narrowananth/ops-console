import {
  type FeedbackBody,
  type FeedbackSetting,
  feedbackReportSchema,
  feedbackSettingSchema,
  type TriageBody,
  triageStartedSchema,
} from '@ops-console/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { z } from 'zod';
import { apiGet, apiSend } from './api';
import { queryKeys } from './queries';

const keys = {
  reports: ['feedback', 'reports'] as const,
  setting: ['feedback', 'setting'] as const,
};

/** Every Feedback report kept on this machine, newest first. */
export function useFeedbackReports() {
  return useQuery({
    queryKey: keys.reports,
    queryFn: () => apiGet('/feedback', z.object({ data: z.array(feedbackReportSchema) })).then((body) => body.data),
    refetchInterval: 10_000,
  });
}

/** Keeps a report the operator wrote; nothing is sent. */
export function useFileFeedback() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: FeedbackBody) =>
      apiSend('POST', '/feedback', body, z.object({ data: feedbackReportSchema })).then((result) => result.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: keys.reports }),
  });
}

export function useDeleteFeedback() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => apiSend('DELETE', `/feedback/${id}`, undefined, z.unknown()),
    onSettled: () => void client.invalidateQueries({ queryKey: keys.reports }),
  });
}

/** When a Session's agent may file a report with `send_feedback`. */
export function useFeedbackSetting() {
  return useQuery({
    queryKey: keys.setting,
    queryFn: () => apiGet('/feedback/setting', z.object({ data: feedbackSettingSchema })).then((body) => body.data),
  });
}

export function useSaveFeedbackSetting() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (setting: FeedbackSetting) =>
      apiSend('PUT', '/feedback/setting', setting, z.object({ data: feedbackSettingSchema })).then((body) => body.data),
    onSuccess: (setting) => client.setQueryData(keys.setting, setting),
  });
}

/** Starts a Triage Session: its first run carries the playbook, this install's facts and what went wrong. */
export function useStartTriage() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (body: TriageBody) =>
      apiSend('POST', '/triage', body, z.object({ data: triageStartedSchema })).then((result) => result.data),
    onSuccess: () => void client.invalidateQueries({ queryKey: queryKeys.sessions }),
  });
}
