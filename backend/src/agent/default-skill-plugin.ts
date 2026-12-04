import { rm } from 'node:fs/promises';
import path from 'node:path';
import { Inject, Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { DATA_DIR } from '../common/data-dir';
import { DEFAULT_SKILLS } from '../playbooks/default-skills';
import { DEFAULT_SKILL_PLUGIN, writeSkillPlugin } from './skill-plugin';

/**
 * The default skills as one plugin folder in the data folder, written when the daemon starts and shared by every run
 * that loads them. Rewritten from scratch each start, so an update changes the text and a removed skill goes.
 */
@Injectable()
export class DefaultSkillPlugin implements OnApplicationBootstrap {
  readonly folder: string;

  constructor(@Inject(DATA_DIR) dataDir: string) {
    this.folder = path.join(dataDir, 'default-skills');
  }

  async onApplicationBootstrap(): Promise<void> {
    await rm(this.folder, { recursive: true, force: true });
    await writeSkillPlugin(this.folder, DEFAULT_SKILLS, {
      name: DEFAULT_SKILL_PLUGIN,
      description: 'The skills the console gives every run for documents and diagrams',
    });
  }

  /** The `plugins` entry that loads them. */
  plugin() {
    return { type: 'local' as const, path: this.folder, skipMcpDiscovery: true };
  }

  /** The names the SDK's `skills` option takes for them, so a Playbook run's allowlist keeps them. */
  names(): string[] {
    return DEFAULT_SKILLS.map((skill) => `${DEFAULT_SKILL_PLUGIN}:${skill.name}`);
  }
}
