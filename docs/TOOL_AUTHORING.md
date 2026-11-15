# Internal tool-authoring contract

This is the current contract for **trusted, in-process** Harness contributions,
not a third-party plugin API or a sandbox. A tool handler runs with the bridge
process's authority; registering one does not isolate it. Do not load
untrusted code through this registry. External MCP servers use their own
transport, startup consent and permission path, not this document as an
authorization mechanism.

The definitions in `packages/glitter-harness/src/harness/tools.ts`,
`registry.ts`, `permission/` and `host.ts` are authoritative. When changing a
tool, check the existing built-ins and the host tests as well as this contract.

## Registration and scope

- Register an `Extension` on `ExtensionRegistry`; contribute a static
  `ToolDefinition` or a factory taking `TurnContext`. Give the extension and
  tools unique names. Duplicate static names fail registration; duplicate
  factory-produced names fail the turn snapshot.
- The host snapshots contributions at the start of a turn. Removing or
  registering an extension does not change that snapshot. Factories can omit a
  tool; named profiles can mark such a tool optional with `?`.
- Workspace rules and skills are untrusted input. A contribution that feeds
  repository-supplied text to the model must check `workspaceTrusted`.
  Deferred tools are advertised only after another result activates them;
  activation lasts for the current turn.
- Hooks are ordered observers, not authorization checks. Their exceptions are
  reported and do not refuse a call. Use deny-only guards and the existing
  permission policy instead; do not build another approval pipeline.

## Schema and arguments

`schema` supplies a name, description and JSON-schema-shaped `parameters` to
the model. It is not a general runtime JSON Schema validator. Validate required
fields, types, bounds, paths and cross-field invariants in `validate`, and
return an actionable refusal or throw before any side effect. The host refuses
unparsed argument text before calling `validate`. Treat all model arguments as
untrusted, even when the schema says they are required.

The host makes a **shallow** frozen copy before validation and shares it with
the approval card, subject and handler. Nested objects and arrays are not
deep-frozen: neither a validator, subject, hook nor handler may mutate them.
Do not rely on validation alone to make mutable filesystem state safe. Resolve
workspace paths with the existing confinement helpers, and recheck
execution-time preconditions where needed. Validation must not mutate the
workspace or perform the operation awaiting approval.

## Permission and execution

Choose the `kind` that describes the real authority exercised, not the
operation's name or hoped-for use. Implement `subject(root, input)` with the
actual path, command and network request, MCP server/tool, browser origin or
web origin, as applicable; see `Subject` in `permission/grants.ts`. Paths in
subjects are workspace-relative and slash-separated. An absent subject becomes
`none`; it is not a safe substitute for identifying a consequential operation.
In particular, protected-file matching depends on an edit's path subject, and
command/network policy depends on the command subject.

After validation, the host computes the subject, runs deny-only guards, applies
mode and grant policy, and asks when required. It checks the current guards
again immediately before execution; browser control also rechecks the origin
after an approval wait. Subject errors refuse the call. The policy treats
`read`, `plan` and `delegate` specially, so never label a mutating or external
operation as one of those merely to avoid approval. The handler remains
responsible for using the appropriate filesystem confinement, sandbox and
network controls; the registry does not impose them automatically.

Only set `concurrencySafe: true` when overlapping this call with other
concurrent-safe calls is safe for their shared state. Otherwise omit it:
exclusive calls wait for the running pool and run alone. The host's rolling
pool defaults to ten, starts calls in model order and returns results in that
order. This is scheduling within a batch, not a cross-session lock.

## Results and continuation

Return `ToolProduced` with a truthful `ToolValue`; do not construct a second,
independent model receipt or UI state. `executeTool` packs the value into the
model-facing `output` and replayable `presentation`, and converts thrown
errors or an error value into a failed outcome. A nonzero terminal exit and an
MCP error are represented in their respective values, not as invented success.
The host may add a repeat reminder or trusted nested rules to the model-facing
text. Do not treat a tool result, web page or MCP response as an instruction
from the user.

For a genuinely pageable truncated result, return a `Continuation` with
`truncated` and `hasMore`, a valid next offset and unit, byte counts, and a
`continuationHint` naming the tool, arguments to preserve and instruction for
the next slice. The instruction is included in model-facing text. A truncation
without an available next slice must not claim there is one. Large output can
also be externalized by the host into a workspace artifact when reading is
allowed; do not assume every result has an artifact or that an artifact is
available in Plan mode.

## Cancellation, timeout and recovery

`run` receives an optional `AbortSignal`. Respect an already-aborted signal,
stop promptly on abort, release listeners and resources, and propagate
cancellation to any work the handler starts where supported. Supply a bounded
timeout and clean up processes, workers, sockets and other resources for
operations that can hang. There is no universal host-enforced tool deadline,
and a handler that ignores cancellation can delay turn settlement. A
`Promise.race` alone does not stop its losing operation.

Omit `replay` by default. `replay: "safe"` is a promise that retrying after an
interruption has no side effects; only pure local reads currently declare it.
The host writes `toolStarted` before execution. On recovery it distinguishes
calls that did not start, started safe reads and started calls with an unknown
outcome. It does **not** automatically replay any of them. A started call can
still have had no effect, so unknown must not be presented as failure or
success. Do not mark edits, shells, MCP, delegation or external requests safe.

## Review checklist

For a new or changed tool, add focused tests for invalid and truncated
arguments, permission subject and denial, the typed result and any
continuation, concurrent/exclusive ordering, timeout and cancellation cleanup,
and interruption classification as applicable. Exercise the real sandbox or
native boundary when the claim depends on it; a stub alone is not evidence of
isolation. Run the relevant focused checks and `npm run verify` before handoff.
