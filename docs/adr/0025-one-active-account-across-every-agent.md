# One active account across every agent

The console has one active Agent account across every agent it drives. Auto-switch and Smart usage rank every agent's accounts together, and a new Session starts on the active account's agent. A running Session moves to another agent only when its own agent has no account with room.

## Consequences

Limits on one agent's accounts spill over to another agent without the operator choosing, so the next Session may run on a different agent. A Session keeps its agent while that agent can still run it.

## Considered Options

- **One active account per agent**: simpler to explain. It lost because work would stop when one agent's accounts ran out while another's had room.
