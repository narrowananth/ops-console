import { type DynamicModule, Module } from '@nestjs/common';
import { OPEN_PR_BRANCHES } from '../repos/open-pr-branches';
import { AgentReviewsService } from './agent-reviews.service';
import { AnonymousSessionsService } from './anonymous-sessions.service';
import { CliGitHosts } from './cli-git-hosts';
import { EditorsController } from './editors.controller';
import { FileMenuController, ProjectSearchController } from './file-menu.controller';
import { FileMenuService } from './file-menu.service';
import { FOLDER_OPENER, type FolderOpener, openFolder } from './folder-opener';
import { GitActionsService } from './git-actions.service';
import { GIT_HOSTS, type GitHosts } from './git-host';
import { HookCommits } from './hook-commits';
import { PrActionsService } from './pr-actions.service';
import { PrFixSessionsService } from './pr-fix-sessions.service';
import { PrHostActionsController } from './pr-host-actions.controller';
import { PrHostActionsService } from './pr-host-actions.service';
import { PrHostWrites } from './pr-host-writes';
import { PrLinksService } from './pr-links.service';
import { PullRequestOpeningService } from './pull-request-opening.service';
import { PullRequestsService } from './pull-requests.service';
import { RepoJoinService } from './repo-join.service';
import { SessionAutoSettle } from './session-auto-settle';
import { SessionDelegationService } from './session-delegation.service';
import { SessionDiffs } from './session-diffs.service';
import { SessionSpawnService } from './session-spawn.service';
import { StorageCleanupService } from './storage-cleanup.service';
import { PullRequestsController, WorkspaceSessionsController } from './workspace.controller';
import { WorkspaceSessionsService } from './workspace-sessions.service';
import { WorktreeCleanupController } from './worktree-cleanup.controller';
import { WorktreeCleanup } from './worktree-cleanup.service';
import { WorktreeSetups } from './worktree-setups';

/** Workspace: Sessions in a Repo or a folder of their own, their branches, and the pull requests on the Git host. */
@Module({})
export class WorkspaceModule {
  static forRoot(config: { hosts?: GitHosts; opener?: FolderOpener } = {}): DynamicModule {
    return {
      module: WorkspaceModule,
      global: true,
      controllers: [
        WorkspaceSessionsController,
        PullRequestsController,
        FileMenuController,
        EditorsController,
        ProjectSearchController,
        PrHostActionsController,
        WorktreeCleanupController,
      ],
      providers: [
        { provide: GIT_HOSTS, useValue: config.hosts ?? new CliGitHosts() },
        { provide: FOLDER_OPENER, useValue: config.opener ?? openFolder },
        PullRequestsService,
        AgentReviewsService,
        HookCommits,
        WorktreeSetups,
        PrHostWrites,
        PrActionsService,
        PrHostActionsService,
        PrFixSessionsService,
        PrLinksService,
        WorkspaceSessionsService,
        FileMenuService,
        PullRequestOpeningService,
        GitActionsService,
        AnonymousSessionsService,
        RepoJoinService,
        SessionSpawnService,
        SessionDelegationService,
        SessionAutoSettle,
        SessionDiffs,
        StorageCleanupService,
        WorktreeCleanup,
        { provide: OPEN_PR_BRANCHES, useExisting: PullRequestsService },
      ],
      exports: [
        PullRequestsService,
        PullRequestOpeningService,
        GitActionsService,
        WorkspaceSessionsService,
        AnonymousSessionsService,
        WorktreeCleanup,
        OPEN_PR_BRANCHES,
        FOLDER_OPENER,
      ],
    };
  }
}
