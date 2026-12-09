# Specs

One file per change, `<slug>.md`. `/spec <description>` writes it; `/ship <slug>` builds it and sets
its Status to `shipped` in the same PR. The template lives in `.agents/skills/spec/SKILL.md`.
A spec's Status is `draft`, `ready` or `shipped`, and its text says what the code does now. A change that alters part of
a shipped spec updates that spec in the same PR. A change that replaces a spec in whole deletes it; git keeps the old
text.
