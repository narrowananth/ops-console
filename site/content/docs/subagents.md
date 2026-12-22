# Subagents and spawned Sessions

Follow the subagents a run starts, and let the agent start a Session in each of several Repos at once.

## Subagents

The agent splits work that has independent parts into subagents, one per part, each with its own brief, and gives you one merged answer. Subagents share the Session's worktree.

While any subagent works, a row above the composer reads "Waiting on N subagents", with Stop. Hover it for each one and how long it has run. Stop ends the run and every subagent with it.

A turn that started subagents ends with a row of their avatars, how many are working, done, failed or stopped, and how long since the first started. Open it for the list. Hover a subagent for its title, model, state and the Session's branch.

When a subagent asks for an Approval, a line above the composer reads "Subagent needs approval", with Open approval.

## Lineage

The Session panel's Lineage section lists the Session that started this one, the Sessions this one started, and the subagents of its latest run, working ones first. The heading counts the ones running.

## Spawned Sessions

In a Session you started, in a Repo or without one, ask the agent to do a task in several Repos. It starts one Session per Repo, all at once, with no Approval:

> Bump the logging library in the api, worker and web Repos, and open a pull request in each.

Each spawned Session:

- works in its own worktree, on a new branch from the Repo's default branch;
- takes the calling Session's model, effort and Access mode;
- commits, with the Repo's hooks, and opens a pull request when done;
- joins the calling Session's [group](/docs/session-list/#session-groups);
- is a normal Session you can stop, retry or delete on its own.

The calling Session shows a batch card under the turn: each child with its Repo, state, branch and pull request, live. Stopping the calling Session leaves the children running.

The agent cannot spawn from a Verification, a Fix, a pull request Session or a Session that was spawned itself. A call that names a Repo you have not imported, or one Repo twice, starts nothing and says why.
