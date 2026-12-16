import { Injectable } from '@nestjs/common';
import type { NewRelicQuery } from '../new-relic-tool';
import type { PrActionTools, PullRequestOpener, RepoJoiner, SessionSpawner } from '../pull-request-tool';
import type { BrowserTools, ProcessTools } from '../session-tools';
import type { SetupTools } from '../setup-tools';

/**
 * Who runs the console's own tools. Other modules set them once through `AgentRuntime`, which this module does not
 * import; the drivers offer them to their runs.
 */
@Injectable()
export class ConsoleTools {
  /** Who opens a pull request when the agent asks. Set once by the Workspace. */
  opener: PullRequestOpener | null = null;
  /** Who posts a PR action Session's results when its agent calls the submit tool. Set once by the Workspace. */
  prActionTools: PrActionTools | null = null;
  /** Who moves an Anonymous Session into a Repo when the agent asks. Set once by the Workspace. */
  joiner: RepoJoiner | null = null;
  /** Who starts Sessions in several Repos when the agent asks. Set once by the Workspace. */
  spawner: SessionSpawner | null = null;
  /** Who runs the browser tools. Set once by the Browser module. */
  browserTools: BrowserTools | null = null;
  /** Who runs the New Relic query tool, with the User API key only the daemon holds. Set once by the Monitor module. */
  newRelicQuery: NewRelicQuery | null = null;
  /** Who runs the setup tools of an Anonymous Session. Set once by the Anonymous tools module. */
  setupTools: SetupTools | null = null;
  /** Who runs the process tools. Set once by the Processes module. */
  processTools: ProcessTools | null = null;
}
