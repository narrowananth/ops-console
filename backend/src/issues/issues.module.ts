import { type DynamicModule, Module } from '@nestjs/common';
import { HostedServers } from '../connectors/hosted-servers';
import { STORE, type Store } from '../db/store';
import { KEYCHAIN, type Keychain } from '../keychain/keychain';
import { ISSUE_TRACKERS, type IssueTrackers } from './issue-tracker';
import { IssuesController } from './issues.controller';
import { IssuesService } from './issues.service';
import { type TrackerApis, TrackerSignIns } from './tracker-sign-ins';

/** Issues: each Repo's issues on its tracker, the Sessions that work on them, and the tracker tokens the console keeps. */
@Module({})
export class IssuesModule {
  /** `trackers` stands in for every tracker; left out, the console signs in to each as `TrackerSignIns` says. */
  static forRoot(config: { trackers?: IssueTrackers; apis?: TrackerApis } = {}): DynamicModule {
    return {
      module: IssuesModule,
      controllers: [IssuesController],
      providers: [
        {
          provide: ISSUE_TRACKERS,
          // The Connectors module is left out of some daemons; then only kept tokens sign in.
          inject: [KEYCHAIN, STORE, { token: HostedServers, optional: true }],
          useFactory: (keychain: Keychain, store: Store, hosted?: HostedServers): IssueTrackers => {
            if (config.trackers) return config.trackers;
            return new TrackerSignIns(
              keychain,
              store,
              hosted ? (id) => hosted.issueTrackerServer(id) : null,
              config.apis,
            );
          },
        },
        IssuesService,
      ],
    };
  }
}
