import { randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable } from '@nestjs/common';
import {
  BROWSER_SETTING,
  BROWSER_SETTING_DEFAULT,
  type BrowserProfile,
  type BrowserSetting,
  browserSettingSchema,
  ErrorCode,
  INCOGNITO_PROFILE,
  MAX_BROWSER_PROFILES,
  SESSION_PROFILE,
} from '@ops-console/shared';
import { z } from 'zod';
import { DATA_DIR } from '../common/data-dir';
import { ApiError } from '../common/errors';
import { STORE, type Store } from '../db/store';
import { RepoSettingsService } from '../settings/repo-settings.service';
import { SettingsRegistry } from '../settings/settings.registry';
import { SettingsService } from '../settings/settings.service';
import { type ImportedCookie, readJar } from './cookie-import';

/** A cookie's name, domain and path: a jar holds one cookie per key. */
export const cookieKey = (cookie: Pick<ImportedCookie, 'name' | 'domain' | 'path'>): string =>
  `${cookie.name}\n${cookie.domain}\n${cookie.path}`;

/** The named profiles, by id. */
const PROFILES_SETTING = 'browser_profiles';
/** Each Session's choice: `session`, `incognito` or a profile id. */
const CHOICES_SETTING = 'browser_session_profiles';

const storedProfile = z.object({ id: z.string(), name: z.string(), created_at: z.string() });
const profilesSchema = z.array(storedProfile);
const choicesSchema = z.record(z.string(), z.string());

/**
 * Settings › Browser and the cookie profiles a Session's Chrome uses. A named profile is a cookie jar on disk that every
 * Session picking it shares: its cookies go into the Session's Chrome when it starts and come back while it runs.
 */
@Injectable()
export class BrowserProfiles {
  private readonly jarTurns = new Map<string, Promise<void>>();

  constructor(
    @Inject(DATA_DIR) private readonly dataDir: string,
    @Inject(STORE) private readonly store: Store,
    @Inject(SettingsService) private readonly settings: SettingsService,
    @Inject(RepoSettingsService) private readonly repoSettings: RepoSettingsService,
    @Inject(SettingsRegistry) registry: SettingsRegistry,
  ) {
    registry.register({ key: BROWSER_SETTING, schema: browserSettingSchema, default: BROWSER_SETTING_DEFAULT });
    registry.register({ key: PROFILES_SETTING, schema: profilesSchema, default: [] });
    registry.register({ key: CHOICES_SETTING, schema: choicesSchema, default: {} });
  }

  setting(): BrowserSetting {
    return this.settings.get(BROWSER_SETTING, browserSettingSchema);
  }

  /** The agent's browser tools in a Session of this Repo: the Repo's own choice, else the console's. */
  agentAccess(repoId: string | null): boolean {
    return this.repoSettings.resolve(repoId, 'browser.agent_access').value !== false;
  }

  private stored(): z.infer<typeof profilesSchema> {
    return this.settings.get(PROFILES_SETTING, profilesSchema);
  }

  private choices(): Record<string, string> {
    return this.settings.get(CHOICES_SETTING, choicesSchema);
  }

  jarFile(profileId: string): string {
    return path.join(this.dataDir, 'browser-profiles', `${profileId}.json`);
  }

  async list(): Promise<BrowserProfile[]> {
    const choices = Object.values(this.choices());
    const profiles = await Promise.all(
      this.stored().map(async (profile) => ({
        ...profile,
        cookies: (await readJar(this.jarFile(profile.id))).length,
        sessions: choices.filter((choice) => choice === profile.id).length,
      })),
    );
    return profiles.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A choice that names a profile that is gone reads as the Session's own. */
  private valid(choice: string): string {
    if (choice === SESSION_PROFILE || choice === INCOGNITO_PROFILE) return choice;
    return this.stored().some((profile) => profile.id === choice) ? choice : SESSION_PROFILE;
  }

  /** The Session's choice, or the default it starts with, which is kept for it then. */
  choiceOf(sessionId: string): string {
    const own = this.choices()[sessionId];
    if (own !== undefined) return this.valid(own);
    return this.valid(this.setting().default_profile);
  }

  /** Remembers the Session's choice; throws for a profile that does not exist. */
  choose(sessionId: string, choice: string): void {
    if (this.valid(choice) !== choice) throw new ApiError(404, ErrorCode.NotFound, 'No such browser profile');
    this.write(CHOICES_SETTING, { ...this.choices(), [sessionId]: choice });
  }

  forget(sessionId: string): void {
    const { [sessionId]: _gone, ...rest } = this.choices();
    if (_gone !== undefined) this.write(CHOICES_SETTING, rest);
  }

  /** The Sessions that use the profile now. */
  sessionsUsing(profileId: string): string[] {
    return Object.entries(this.choices()).flatMap(([session, choice]) => (choice === profileId ? [session] : []));
  }

  async create(name: string): Promise<BrowserProfile> {
    const profiles = this.stored();
    if (profiles.length >= MAX_BROWSER_PROFILES) {
      throw new ApiError(409, ErrorCode.InvalidState, `A console keeps at most ${MAX_BROWSER_PROFILES} profiles`);
    }
    this.unique(name, null);
    const profile = { id: randomUUID(), name, created_at: new Date().toISOString() };
    this.write(PROFILES_SETTING, [...profiles, profile]);
    return { ...profile, cookies: 0, sessions: 0 };
  }

  rename(profileId: string, name: string): void {
    this.require(profileId);
    this.unique(name, profileId);
    this.write(
      PROFILES_SETTING,
      this.stored().map((profile) => (profile.id === profileId ? { ...profile, name } : profile)),
    );
  }

  /** Deletes the profile and its jar; its Sessions go back to their own cookies, and the default to the Session's. */
  async remove(profileId: string): Promise<string[]> {
    this.require(profileId);
    const moved = this.sessionsUsing(profileId);
    this.store.write((tx, emit) => {
      this.settings.set(
        tx,
        PROFILES_SETTING,
        this.stored().filter((profile) => profile.id !== profileId),
      );
      this.settings.set(
        tx,
        CHOICES_SETTING,
        Object.fromEntries(Object.entries(this.choices()).filter(([, choice]) => choice !== profileId)),
      );
      const setting = this.setting();
      const keys = [PROFILES_SETTING, CHOICES_SETTING];
      if (setting.default_profile === profileId) {
        this.settings.set(tx, BROWSER_SETTING, { ...setting, default_profile: SESSION_PROFILE });
        keys.push(BROWSER_SETTING);
      }
      emit('settings.updated', { keys });
    });
    // A change under way ends first, or it would put the file back.
    await this.jarTurns.get(profileId);
    await rm(this.jarFile(profileId), { force: true });
    return moved;
  }

  async saveJar(profileId: string, cookies: ImportedCookie[]): Promise<void> {
    // A Chrome hands its cookies over once more when it closes, also after its profile was deleted.
    this.require(profileId);
    const file = this.jarFile(profileId);
    await mkdir(path.dirname(file), { recursive: true });
    // Written beside it and moved over it, so a reader never sees half a file.
    const next = `${file}.${randomUUID()}.tmp`;
    await writeFile(next, JSON.stringify(cookies), { mode: 0o600 });
    await rename(next, file);
  }

  /** Adds cookies to a jar; one of the same name, domain and path is replaced. */
  addToJar(profileId: string, cookies: ImportedCookie[]): Promise<void> {
    return this.changeJar(profileId, [], cookies);
  }

  /**
   * Applies what one Session's Chrome changed since it last looked: cookies it dropped and cookies it set. Sessions
   * that share the profile change it in turn, so none writes over another's change.
   */
  changeJar(profileId: string, removed: string[], changed: ImportedCookie[]): Promise<void> {
    const before = this.jarTurns.get(profileId) ?? Promise.resolve();
    const turn = before.then(async () => {
      const merged = new Map((await readJar(this.jarFile(profileId))).map((cookie) => [cookieKey(cookie), cookie]));
      for (const key of removed) merged.delete(key);
      for (const cookie of changed) merged.set(cookieKey(cookie), cookie);
      await this.saveJar(profileId, [...merged.values()]);
    });
    const settled = turn.catch(() => {});
    this.jarTurns.set(profileId, settled);
    void settled.then(() => {
      if (this.jarTurns.get(profileId) === settled) this.jarTurns.delete(profileId);
    });
    return turn;
  }

  async readJar(profileId: string): Promise<ImportedCookie[]> {
    return readJar(this.jarFile(profileId));
  }

  require(profileId: string): void {
    if (!this.stored().some((profile) => profile.id === profileId))
      throw new ApiError(404, ErrorCode.NotFound, 'No such browser profile');
  }

  private unique(name: string, except: string | null): void {
    const taken = this.stored().some(
      (profile) => profile.id !== except && profile.name.toLowerCase() === name.toLowerCase(),
    );
    if (taken) throw new ApiError(409, ErrorCode.Duplicate, `A profile named ${name} already exists`);
  }

  private write(key: string, value: unknown): void {
    this.store.write((tx, emit) => {
      this.settings.set(tx, key, value);
      emit('settings.updated', { keys: [key] });
    });
  }
}
