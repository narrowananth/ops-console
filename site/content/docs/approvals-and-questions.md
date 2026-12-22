# Approvals and questions

When the agent needs you, the Session moves to Needs you and the request opens above the message box.

## Approvals

An Approval is the agent asking before an edit or a command. Which ones ask depends on the Session's [Access mode](/docs/sessions/#access-modes): Full access asks nothing, Supervised asks the most. In [Plan mode](/docs/plan-mode/) every edit and command asks.

| Button | Does |
| ------ | ---- |
| Approve | Lets the agent run it once |
| Deny | Refuses it. The agent is told no and carries on |
| Allow for this Session | Approves, and stops asking about the same thing in this Session |
| Always allow | Approves, and stops asking about it in every Session |
| Stop turn | Refuses it and ends the agent's turn |

The buttons offered depend on what the agent asked. When a subagent asks, a line above the composer names it, and Open approval scrolls to the request.

## Agent questions

The agent can ask you a question with options. A question waits for you in every Access mode, Full access too.

1. Read the question and pick an option, or type an answer. Keys 1 to 9 pick an option.
2. With several questions, each keeps its own answer. Move between them with Back and Next.
3. Press Send on the last one.

Picking an option after typing moves your typed text to the message box, so it is not lost. Put back undoes that.

Dismiss (×) ends the question without an answer. The agent is told you dismissed it and carries on.

A message you type while a question is open waits in the queue. It does not answer the question.

## Secrets

When the agent needs a password or key, it asks in a Masked field. The value goes to the console, never to the agent, the transcript or a log. The agent gets a placeholder in its place. See [Secrets](/docs/secrets/).

## When you are away

A request that waits raises a notification when you have them on. See [Notifications](/docs/notifications/). Stop, a pause or a console restart ends open questions without an answer.
