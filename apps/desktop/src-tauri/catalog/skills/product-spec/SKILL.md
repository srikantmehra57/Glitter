---
name: product-spec
description: Turn an idea into a short product spec — problem, users, goals and non-goals, prioritized requirements, metrics, risks and rollout.
---

# Product spec

A spec exists so the team builds the right thing once. Keep it short enough to
be read in full; link out for detail.

## Before you write

1. Find the evidence: user requests, support tickets, analytics, research, the
   current behaviour in the product. Separate what is known from what is assumed.
2. Write the problem in one or two sentences, from the user's side, without
   naming a solution.
3. If the problem is unclear or the evidence is thin, stop and say what is
   missing. A confident spec on a guess is worse than a question.

## Template

```markdown
# <Feature name>

## Problem
Who has it, how often, what it costs them today. Evidence, with links.

## Users
Primary and secondary users, and the job each is trying to get done.

## Goals
Outcomes, not features. Each one measurable.

## Non-goals
What this deliberately does not do, so scope stays fixed.

## Requirements
| P | Requirement | Acceptance criteria |
|---|---|---|
| P0 | Must ship for the release to make sense | Given / when / then |
| P1 | Important, can follow shortly | … |
| P2 | Nice to have | … |

## User experience
The main flow, key states (empty, loading, error, permissions), and links to
designs.

## Success metrics
Primary metric with baseline and target; guardrail metrics that must not get
worse; how and when they will be read.

## Risks and open questions
Technical, legal, privacy, adoption. Each open question has an owner.

## Rollout
Phases, flags, who gets it first, the rollback trigger, and what support and
docs need.
```

## Prioritizing

Score candidates by impact (reach × size of the improvement) against effort and
confidence. Prefer the smallest version that tests whether the value is real,
and say which assumption it tests. State every trade-off you made and what you
gave up.

## Review

Before sharing, check that every P0 has acceptance criteria, every goal has a
metric, non-goals exist, and an engineer could estimate the work from the page.
