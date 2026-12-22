import { LEASE_RENEW_MS, LEASE_TTL_MS } from '@ops-console/shared';
import { useEffect } from 'react';
import { z } from 'zod';
import { create } from 'zustand';
import { apiSend } from './api';
import { randomId } from './random-id';
import { sessionToken } from './session';

/** A tab counts as in use this long after the operator last touched it. */
const RECENT_MS = 60_000;

type Shown = { holders: Record<string, string> };

/** The Repos of the Sessions this tab shows, by the view that shows each, so two views of one Repo hold it once. */
const useShownRepos = create<Shown>(() => ({ holders: {} }));

let nextHolder = 0;

/** The Session view says which Repo it shows; the background fetch covers it while this tab is visible. */
export function useShowsRepo(repoId: string | null | undefined): void {
  useEffect(() => {
    if (!repoId) return;
    const holder = String(nextHolder++);
    useShownRepos.setState((state) => ({ holders: { ...state.holders, [holder]: repoId } }));
    return () =>
      useShownRepos.setState((state) => {
        const { [holder]: _gone, ...rest } = state.holders;
        return { holders: rest };
      });
  }, [repoId]);
}

/** One id per tab, so each tab's lease stands alone. */
const CLIENT_ID = randomId();

function send(repoIds: string[], foreground: boolean, lowPower: boolean): void {
  if (sessionToken() === null) return;
  void apiSend(
    'PUT',
    `/background-activity/leases/${CLIENT_ID}`,
    { repo_ids: repoIds, foreground, low_power: lowPower, ttl_ms: LEASE_TTL_MS },
    z.unknown(),
  ).catch(() => {});
}

/** Low on battery: discharging at 20% or less. */
const LOW_BATTERY = 0.2;

type BatteryManager = EventTarget & { charging: boolean; level: number };

/** The browser's Battery API, where it has one (Chromium); others never count as low. */
function batteryOf(): Promise<BatteryManager> | null {
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManager> };
  return typeof nav.getBattery === 'function' ? nav.getBattery() : null;
}

/**
 * Keeps this tab's Background activity lease: while the tab is visible it names the Repos its Session views show,
 * renewed every 75 seconds and at each change; hidden, it names none. Mounted once, in the shell.
 */
export function useBackgroundLease(): void {
  useEffect(() => {
    let touched = Date.now();
    let last = '';
    let lowPower = false;
    const current = () => {
      const visible = document.visibilityState === 'visible';
      const repoIds = visible ? [...new Set(Object.values(useShownRepos.getState().holders))].sort() : [];
      const foreground = visible && (document.hasFocus() || Date.now() - touched < RECENT_MS);
      return { repoIds, foreground };
    };
    const report = (force: boolean) => {
      const { repoIds, foreground } = current();
      const key = JSON.stringify([repoIds, foreground, lowPower]);
      // Nothing shown and nothing said before: no lease to keep.
      if (!force && key === last) return;
      if (last === '' && repoIds.length === 0) {
        last = key;
        return;
      }
      last = key;
      send(repoIds, foreground, lowPower);
    };
    const touch = () => {
      const was = current().foreground;
      touched = Date.now();
      if (!was) report(false);
    };
    const onChange = () => report(false);
    let battery: BatteryManager | null = null;
    const readBattery = () => {
      if (!battery) return;
      lowPower = !battery.charging && battery.level <= LOW_BATTERY;
      report(false);
    };
    void batteryOf()
      ?.then((found) => {
        battery = found;
        found.addEventListener('levelchange', readBattery);
        found.addEventListener('chargingchange', readBattery);
        readBattery();
      })
      .catch(() => {});
    const renew = setInterval(() => {
      if (document.visibilityState === 'visible' && current().repoIds.length > 0) report(true);
    }, LEASE_RENEW_MS);
    const unsubscribe = useShownRepos.subscribe(onChange);
    document.addEventListener('visibilitychange', onChange);
    window.addEventListener('focus', onChange);
    window.addEventListener('blur', onChange);
    document.addEventListener('pointerdown', touch);
    document.addEventListener('keydown', touch);
    report(false);
    return () => {
      clearInterval(renew);
      unsubscribe();
      document.removeEventListener('visibilitychange', onChange);
      window.removeEventListener('focus', onChange);
      window.removeEventListener('blur', onChange);
      document.removeEventListener('pointerdown', touch);
      document.removeEventListener('keydown', touch);
      battery?.removeEventListener('levelchange', readBattery);
      battery?.removeEventListener('chargingchange', readBattery);
    };
  }, []);
}
