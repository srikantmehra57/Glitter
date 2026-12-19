---
name: playwright-testing
description: Write and fix Playwright end-to-end tests that are stable — user-facing locators, retrying assertions, isolated state, traces.
---

# Playwright testing

An end-to-end test proves a user can finish a journey. It should fail only when
that journey is broken, never because of timing or another test.

## Before you write

1. Read `playwright.config.*`: the `baseURL`, projects (browsers, devices),
   `webServer`, retries and `trace` settings. Reuse its fixtures and page objects.
2. Pick the journey and its single observable outcome. One test, one outcome.
3. Run the app and walk the journey once by hand or with codegen
   (`npx playwright codegen <url>`) to learn the real roles and labels.

## Locators

Use what a user perceives, in this order:

1. `page.getByRole('button', { name: 'Save' })`, with `exact: true` when needed.
2. `getByLabel` for form fields, `getByPlaceholder` only when there is no label.
3. `getByText` for non-interactive content.
4. `getByTestId` when nothing user-facing is stable.

Narrow with `locator.filter({ hasText })` or by chaining from a region
(`page.getByRole('dialog').getByRole('button', …)`). Never use CSS classes,
`nth-child` or XPath that encode layout. A locator that matches two elements is a
bug: Playwright's strictness error is telling you so.

## Assertions and waiting

- Use web-first assertions that retry until the timeout:
  `await expect(locator).toBeVisible()`, `toHaveText`, `toHaveValue`,
  `toHaveURL`, `toHaveCount`. Never read a value and assert on it synchronously.
- Never `waitForTimeout`. Wait for the thing the user waits for: an element, a
  URL, or a response (`page.waitForResponse`) started before the action.
- Actions already auto-wait for visibility, stability and enablement; do not add
  manual checks before `click` or `fill`.
- Use `expect.soft` to collect several independent checks in one pass.

## Isolation and data

- Each test gets a fresh context. Never depend on another test's order or data.
- Create data through the API or a fixture, not through the UI under test.
- Sign in once in a setup project and reuse it with `storageState`.
- Stub third-party and flaky services with `page.route`; keep your own backend
  real where the journey depends on it.
- Freeze time with `page.clock` when the UI shows dates or timers.

## Debugging a failure

1. Re-run the single test with `--trace on` (or open the retry's trace with
   `npx playwright show-trace`). Read the action log, DOM snapshot and network.
2. Use `--debug` or `--ui` to step through. Use `page.pause()` locally only.
3. A flaky test has a cause: a race with a request, an animation, shared data or
   an ambiguous locator. Fix the cause; do not raise timeouts or add retries.

## Also check

Accessibility with `@axe-core/playwright` on key pages, visual regressions with
`toHaveScreenshot` only where layout is the contract, and the mobile project if
the app is responsive.

## Report

The tests added, the command run, the pass/fail counts per project, and any
journey you could not automate and why.
