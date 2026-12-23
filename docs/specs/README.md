# Specs

One spec per area says how that part of the console works today; [system.md](system.md) maps the modules to them. An
area spec's Status is `current`, and its text says what the code does now.

A change in progress has its own spec, `<slug>.md`, written by `/spec` with Status `draft` or `ready`. `/ship <slug>`
builds it, folds its behavior and decisions into the area specs it touches, and deletes it in the same PR. Git keeps the
old text. The template for both lives in `.agents/skills/spec/SKILL.md`.
