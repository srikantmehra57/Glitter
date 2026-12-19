# Internal tool-authoring contract

An in-process tool runs with the bridge's authority. Route third-party tools
through MCP startup consent and the Harness permission pipeline.

Choose the tool's kind and permission subject by the authority it actually
exercises. A subject carries the real path, command or origin so policy can
ask about the effect the user will authorize. Recheck mutable state when
execution follows approval. Keep validation free of side effects.

Mark operations concurrent only when their shared state can tolerate overlap.
Declare replay safe only for a side-effect-free operation. Preserve an unknown
outcome as unknown after interruption. A timeout or cancellation needs to
reach the underlying operation and release its resources.

Use [ToolDefinition](../packages/glitter-harness/src/harness/tools.ts) and
[Extension](../packages/glitter-harness/src/harness/registry.ts) for the
executable interface. Exercise the real boundary when a change depends on
native authorization or process isolation.
