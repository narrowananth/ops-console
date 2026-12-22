import {
  type AppearanceSettings,
  DEFAULT_APPEARANCE,
  DEFAULT_SESSION_ROW_LAYOUT,
  parseAppearanceSettings,
  parseSessionRowLayout,
  type SessionRowLayout,
  type Typography,
} from '@ops-console/shared';
import { create } from 'zustand';

/** Settings › Appearance's settings beside the theme, and the Session row layout. This browser keeps them. */

const APPEARANCE_KEY = 'ops-console-appearance';
const ROW_LAYOUT_KEY = 'ops-console-session-row-layout';

function readJson(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

type AppearanceState = {
  settings: AppearanceSettings;
  rowLayout: SessionRowLayout;
};

export const useAppearance = create<AppearanceState>(() => ({
  settings: parseAppearanceSettings(readJson(APPEARANCE_KEY)),
  rowLayout: parseSessionRowLayout(readJson(ROW_LAYOUT_KEY)),
}));

function store(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export function setAppearance(patch: Partial<Omit<AppearanceSettings, 'typography'>>): void {
  const settings = { ...useAppearance.getState().settings, ...patch };
  store(APPEARANCE_KEY, settings);
  useAppearance.setState({ settings });
}

export function setTypography(patch: Partial<Typography>): void {
  const now = useAppearance.getState().settings;
  const settings = { ...now, typography: { ...now.typography, ...patch } };
  store(APPEARANCE_KEY, settings);
  useAppearance.setState({ settings });
}

export function resetTypography(): void {
  setTypography(DEFAULT_APPEARANCE.typography);
}

export function setSessionRowLayout(rowLayout: SessionRowLayout): void {
  store(ROW_LAYOUT_KEY, rowLayout);
  useAppearance.setState({ rowLayout });
}

export function resetSessionRowLayout(): void {
  localStorage.removeItem(ROW_LAYOUT_KEY);
  useAppearance.setState({ rowLayout: DEFAULT_SESSION_ROW_LAYOUT });
}
