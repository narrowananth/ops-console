import type { FeedbackTraceEntry } from '@ops-console/shared';
import { and, desc, eq, exists, inArray } from 'drizzle-orm';
import { CONSOLE_TOOLS_SERVER } from '../agent/console-tools-bridge';
import { runSteps, runs } from '../db/schema';
import type { Db } from '../db/store';

/** Most tool calls one report's trace keeps, so a long turn cannot make it huge. */
const TRACE_STEPS_MAX = 60;

/**
 * The tool calls of a Session's last `turns` runs, oldest first: which tool, whether it ended well and how long it took.
 * Never what went in or came out. A tool of the operator's own MCP servers reads `mcp`, since its name says what the
 * operator set up; the console's own tools keep their names.
 */
export function feedbackTrace(db: Db, sessionId: string, turns: number): FeedbackTraceEntry[] {
  const itsSteps = db.select({ id: runSteps.id }).from(runSteps).where(eq(runSteps.runId, runs.id));
  const last = db
    .select({ id: runs.id })
    .from(runs)
    .where(and(eq(runs.sessionId, sessionId), exists(itsSteps)))
    .orderBy(desc(runs.startedAt))
    .limit(turns)
    .all()
    .map((row) => row.id);
  if (last.length === 0) return [];
  const steps = db.select().from(runSteps).where(inArray(runSteps.runId, last)).orderBy(runSteps.startedAt).all();
  return steps.slice(-TRACE_STEPS_MAX).map((step) => ({
    turn: last.indexOf(step.runId) + 1,
    tool: toolLabel(step.tool),
    ok: step.ok,
    ms:
      step.finishedAt === null
        ? null
        : Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt) - step.waitedMs),
  }));
}

/** The console's own tools by their short name; the operator's MCP servers' tools as `mcp`. */
export function toolLabel(tool: string): string {
  const own = `mcp__${CONSOLE_TOOLS_SERVER}__`;
  if (tool.startsWith(own)) return tool.slice(own.length);
  return tool.startsWith('mcp__') ? 'mcp' : tool;
}
