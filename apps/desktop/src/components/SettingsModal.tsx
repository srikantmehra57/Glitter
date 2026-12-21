import { Fragment, lazy, Suspense, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useShallow } from "zustand/react/shallow";
import { Bot, ChevronLeft, ChevronRight, Contrast, Info, Layers3, LayoutGrid, ShieldCheck, X } from "lucide-react";
import { useModalDialog } from "../lib/dialogFocus";
import { describeError } from "../lib/errors";
import { isMacPlatform } from "../lib/format";
import { settingsFields } from "../lib/settingsPersistence";
import { SETTINGS_NAV_GROUPS, SETTINGS_OUTLINE, SETTINGS_SUBPAGES, SETTINGS_TAB_COPY, SETTINGS_TAB_LABELS, matchRanges, settingsEntryPath, settingsPlaceFor, settingsSearch, type SettingsPlace, type SettingsSearchEntry } from "../lib/settingsNav";
import { CHATGPT_PROVIDER, customProviders, providerName } from "../lib/providers";
import { motionReduced } from "../lib/presence";
import { SETTINGS_BACK_CHORD, chordLabel, chordOf } from "../lib/shortcuts";
import { useAppStore } from "../lib/store";
import type { Settings, SettingsTab } from "../lib/types";
import { MeasureGlyph, SearchGlyph, SettingsGlyph } from "./Glyph";
import { GeneralPage } from "./SettingsGeneral";
import { AppearancePage } from "./SettingsAppearance";
import { AgentPage } from "./SettingsAgent";
import { PermissionsPage } from "./SettingsPermissions";
import { Collapse } from "./Presence";
import { AboutPage } from "./SettingsAbout";
import { ModelsPage } from "./ModelsProviders";
const ExtensionsView = lazy(() => import("./ExtensionsView").then((module) => ({ default: module.ExtensionsView })));
const UsageView = lazy(() => import("./UsageView").then((module) => ({ default: module.UsageView })));

/** What every Settings page receives from the shell. */
export type SettingsPageProps = {
  draft: Settings;
  edit: (patch: Partial<Settings>) => void;
  /** The open sub-page, or null on the page itself. */
  view: string | null;
  /** Opens a sub-page on top of the current one. */
  push: (page: string) => void;
  /** Replaces every open sub-page, e.g. to land on a provider after connecting it. */
  replace: (stack: string[]) => void;
  /** A short, temporary message at the foot of the window. */
  notify: (text: string) => void;
};

const PAGE_ICONS = {
  General: SettingsGlyph,
  Appearance: Contrast,
  Models: Layers3,
  Permissions: ShieldCheck,
  Agent: Bot,
  Extensions: LayoutGrid,
  Usage: MeasureGlyph,
  About: Info,
} satisfies Record<SettingsTab, unknown>;

function PageIcon({ tab, size = 15 }: { tab: SettingsTab; size?: number }) {
  const Icon = PAGE_ICONS[tab];
  return <Icon size={size} aria-hidden="true" />;
}

/** The title and help at the top of a page or sub-page. */
export function PageHero({ title, description, mark, actions }: { title: string; description?: ReactNode; mark?: ReactNode; actions?: ReactNode }) {
  return <header className={`settings-hero${mark ? " has-mark" : ""}`}>
    {mark}
    <div className="settings-hero-copy">
      <h2 id="settings-page-title" tabIndex={-1}>{title}</h2>
      {description ? <p>{description}</p> : null}
    </div>
    {actions}
  </header>;
}

/** The provider a `provider:<id>` or `connect:<id>` sub-page is about. */
export function providerPage(view: string | null) {
  const match = view?.match(/^(provider|connect):(.+)$/);
  return match ? { kind: match[1] as "provider" | "connect", id: match[2] } : null;
}

type PageMotion = "tab" | "push" | "pop";

/** The page a tab and its open sub-pages name, as the page renders it. */
const pageKeyOf = (tab: SettingsTab, stack: readonly string[]) => `${tab}\u0000${stack.join("\u0001")}`;

/**
 * Where a page was left when a deeper one opened over it: how far it had
 * scrolled and the row (its `data-setting`) that opened `page`. Going back
 * returns to both.
 */
type Return = { key: string; page: string; scroll: number; opener: string | null };

const FOCUSABLE = "button, input, select, textarea, [tabindex='0']";

/** A field the user types into, where ⌘[ stays with the text. */
function typesText(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  return target instanceof HTMLInputElement && !["checkbox", "radio", "range", "button", "submit", "reset", "color", "file"].includes(target.type);
}

/**
 * Where the page goes once it has rendered: a row (`data-setting`) or a group
 * (`data-setting-section`), tried in order. A search result lights it and
 * focuses its control; a place in the rail only scrolls to it.
 */
type Landing = { targets: string[]; flash: boolean };

function findLanding(root: HTMLElement | null, id: string): HTMLElement | null {
  if (!root) return null;
  const escaped = CSS.escape(id);
  return root.querySelector<HTMLElement>(`[data-setting="${escaped}"]`) ?? root.querySelector<HTMLElement>(`[data-setting-section="${escaped}"]`);
}

/** A result's name, its matching words in the ink tone. */
function Highlighted({ text, query }: { text: string; query: string }) {
  // Unmatched parts stay bare text, so the spaces around a mark stay in the option's name.
  return <>{matchRanges(text, query).map((part, index) => part.match ? <mark key={index}>{part.text}</mark> : <Fragment key={index}>{part.text}</Fragment>)}</>;
}

export function SettingsModal() {
  const s = useAppStore(useShallow((state) => ({
    settingsOpen: state.settingsOpen,
    settingsTab: state.settingsTab,
    settingsStack: state.settingsStack,
    providerStatus: state.providerStatus,
    commitSettings: state.commitSettings,
    setSettingsOpen: state.setSettingsOpen,
    setSettingsStack: state.setSettingsStack,
  })));
  const dialog = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState<Settings>(() => settingsFields(useAppStore.getState()));
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [activeResult, setActiveResult] = useState(0);
  const [landing, setLanding] = useState<Landing | null>(null);
  // `scrolled` only styles the topbar's hairline. It is a ref + DOM class, not
  // state: a state flip re-renders the whole dialog (page included) on every
  // scroll crossing, which is exactly the frame the user is trying to keep.
  const topbarRef = useRef<HTMLDivElement>(null);
  const scrolledRef = useRef(false);
  const syncScrolled = (scrolled: boolean) => {
    if (scrolledRef.current === scrolled) return;
    scrolledRef.current = scrolled;
    topbarRef.current?.classList.toggle("is-scrolled", scrolled);
  };
  const [usageActionsHost, setUsageActionsHost] = useState<HTMLDivElement | null>(null);
  // The open page's places are already there when Settings opens; after that they unfold.
  const railSettled = useRef(false);
  useEffect(() => { railSettled.current = s.settingsOpen; }, [s.settingsOpen]);

  const tab = s.settingsTab;
  const stack = s.settingsStack;
  const view = stack.length ? stack[stack.length - 1] : null;
  // The rail moves at once; the page it opens renders a beat later, so a click
  // on a heavy page (Models, Usage) never holds up the frame that answers it.
  const pageKey = useDeferredValue(pageKeyOf(tab, stack));
  const [pageTab, pageStackKey] = pageKey.split("\u0000") as [SettingsTab, string];
  const pageStack = pageStackKey ? pageStackKey.split("\u0001") : [];
  const pageView = pageStack.length ? pageStack[pageStack.length - 1] : null;
  // A deeper page slides in from the trailing side, a shallower one from the
  // leading side, and a different tab rises in place.
  const previous = useRef({ key: pageKey, tab: pageTab, depth: pageStack.length, motion: "tab" as PageMotion });
  if (previous.current.key !== pageKey) {
    const motion: PageMotion = previous.current.tab !== pageTab ? "tab" : pageStack.length > previous.current.depth ? "push" : "pop";
    previous.current = { key: pageKey, tab: pageTab, depth: pageStack.length, motion };
  }
  const motion = previous.current.motion;

  const edit = (patch: Partial<Settings>) => {
    setDraft((value) => ({ ...value, ...patch }));
    // Every setting is a preference and saves at once.
    void s.commitSettings(patch).catch((error) => setNotice(describeError("Could not save settings", error)));
  };
  // trail[depth] is where the page at that depth was left when a deeper one
  // opened; returning is the trip back under way until that page renders.
  const trail = useRef<Array<Return | undefined>>([]);
  const returning = useRef<Return | null>(null);
  // The row a click on the page came from, for the push it may make.
  const clicked = useRef<string | null>(null);
  useEffect(() => { trail.current = []; }, [tab, s.settingsOpen]);
  const push = (page: string) => {
    const { settingsTab, settingsStack: current } = useAppStore.getState();
    trail.current[current.length] = { key: pageKeyOf(settingsTab, current), page, scroll: bodyRef.current?.scrollTop ?? 0, opener: clicked.current };
    s.setSettingsStack([...current, page]);
  };
  const replace = (next: string[]) => s.setSettingsStack(next);
  /** Back up to the level `depth` (0 is the page itself), to where it was left. */
  const goBack = (depth: number) => {
    const { settingsTab, settingsStack: current } = useAppStore.getState();
    if (depth < 0 || depth >= current.length) return;
    const next = current.slice(0, depth);
    const key = pageKeyOf(settingsTab, next);
    const left = trail.current[depth];
    const known = left?.key === key;
    // The row that opened the page being left, if that page is still the one it opened (a
    // connected provider replaces Add a provider), else the page's own row.
    returning.current = { key, page: current[depth], scroll: known ? left.scroll : 0, opener: known && left.page === current[depth] ? left.opener : null };
    trail.current.length = depth;
    setLanding(null);
    s.setSettingsStack(next);
  };
  const pop = () => goBack(useAppStore.getState().settingsStack.length - 1);
  const mac = isMacPlatform();
  const backKeys = chordLabel(SETTINGS_BACK_CHORD, mac);
  const close = () => { setNotice(""); s.setSettingsOpen(false); };

  const results = settingsSearch(search).slice(0, 12);
  const searching = search.trim().length > 0;
  const openResult = (entry: SettingsSearchEntry) => {
    setSearch("");
    s.setSettingsOpen(true, entry.tab, entry.stack ?? []);
    const target = entry.page ? undefined : entry.target ?? (entry.stack?.length ? undefined : entry.id);
    setLanding(target ? { targets: [target, ...(entry.fallback ? [entry.fallback] : [])], flash: true } : null);
  };
  // A place in the rail: a sub-page opens, a group on the page scrolls into view.
  const openPlace = (place: SettingsPlace) => {
    if (place.page) { setLanding(null); s.setSettingsStack([place.page]); return; }
    if (place.section) {
      if (stack.length) s.setSettingsStack([]);
      setLanding({ targets: [place.section], flash: false });
    }
  };

  const customs = customProviders(s.providerStatus ?? []);
  const titleOf = (page: string | null, owner: SettingsTab): string => {
    if (!page) return SETTINGS_TAB_LABELS[owner];
    const provider = providerPage(page);
    if (provider) return provider.id === "custom" ? "Custom endpoint" : provider.id === CHATGPT_PROVIDER.id ? "ChatGPT" : providerName(provider.id, customs);
    return SETTINGS_SUBPAGES[page]?.title ?? SETTINGS_TAB_LABELS[owner];
  };
  const title = titleOf(view, tab);
  const parentTitle = stack.length ? titleOf(stack.length > 1 ? stack[stack.length - 2] : null, tab) : "";

  useModalDialog(s.settingsOpen, dialog);
  // The app view steps back while Settings is open and returns as it closes. A
  // root attribute drives that, not an app-wide :has() selector, which the
  // engine would re-match on every change anywhere in the window.
  useEffect(() => {
    document.documentElement.dataset.settings = s.settingsOpen ? "open" : "closing";
  }, [s.settingsOpen]);
  useEffect(() => () => { delete document.documentElement.dataset.settings; }, []);
  // The page itself takes focus on opening, so no control greets it with a ring.
  useEffect(() => {
    if (!s.settingsOpen) return;
    dialog.current?.focus();
    setDraft(settingsFields(useAppStore.getState()));
    setNotice("");
    setSearch("");
  }, [s.settingsOpen]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    const back = returning.current;
    if (back && back.key === pageKey) {
      // Back where the page was left: its scroll, and focus on the row that went
      // deeper, so the way down is where the user's eyes and keys already are.
      returning.current = null;
      body?.scrollTo?.(0, back.scroll);
      syncScrolled(back.scroll > 40);
      let row: HTMLElement | null = null;
      for (const id of [back.opener, back.page]) { if (id && (row = findLanding(body, id))) break; }
      const control = row?.matches(FOCUSABLE) ? row : row?.querySelector<HTMLElement>(FOCUSABLE);
      (control ?? body?.querySelector<HTMLElement>("#settings-page-title"))?.focus({ preventScroll: true });
      return;
    }
    // A trip back the user has since turned away from is over.
    const state = useAppStore.getState();
    if (back && pageKeyOf(state.settingsTab, state.settingsStack) !== back.key) returning.current = null;
    body?.scrollTo?.(0, 0);
    syncScrolled(false);
  }, [pageKey, s.settingsOpen]);

  // Once the page it names has rendered, a landing scrolls to its row or group.
  // A search result also lights it briefly and puts focus on its control.
  useLayoutEffect(() => {
    if (!landing || pageView !== view || pageTab !== tab) return;
    let found: HTMLElement | null = null;
    for (const id of landing.targets) { found = findLanding(bodyRef.current, id); if (found) break; }
    if (!found) { setLanding(null); return; }
    const row = found;
    // A row folded away under a disclosure (the Orchestrator's Advanced) opens first.
    const fold = row.closest("details");
    if (fold && !fold.open) fold.open = true;
    if (!landing.flash) {
      row.scrollIntoView?.({ block: "start", behavior: motionReduced() ? "auto" : "smooth" });
      setLanding(null);
      return;
    }
    row.scrollIntoView?.({ block: "center" });
    const lit = row.matches("[data-setting]") ? row : row.querySelector<HTMLElement>(".settings-card") ?? row;
    lit.classList.add("is-flash");
    (row.matches("button") ? row : row.querySelector<HTMLElement>("button, input, textarea, [tabindex='0']"))?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => { lit.classList.remove("is-flash"); setLanding(null); }, 1600);
    return () => { window.clearTimeout(timer); lit.classList.remove("is-flash"); };
  }, [landing, pageKey, pageView, pageTab, view, tab]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(""), 6000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const page: SettingsPageProps = { draft, edit, view: pageView, push, replace, notify: setNotice };
  const staticSub = pageView ? SETTINGS_SUBPAGES[pageView] : undefined;
  // A provider's page draws its own head, with the provider's mark and status.
  const hero = providerPage(pageView) ? null : <PageHero
    title={pageView ? staticSub?.title ?? titleOf(pageView, pageTab) : SETTINGS_TAB_LABELS[pageTab]}
    description={pageView ? staticSub?.description : SETTINGS_TAB_COPY[pageTab]}
    mark={pageView ? undefined : <span className="settings-page-mark"><PageIcon tab={pageTab} size={24} /></span>}
    actions={pageTab === "Usage" && !pageView ? <div className="usage-page-actions" ref={setUsageActionsHost} /> : undefined}
  />;

  return <dialog ref={dialog} className="settings-dialog" tabIndex={-1} aria-labelledby="settings-title" aria-hidden={!s.settingsOpen} onCancel={(event) => { event.preventDefault(); close(); }} onClose={() => s.setSettingsOpen(false)}
    onKeyDown={(event) => {
      // ⌘[ backs up a level, except in a field where the keys belong to the text.
      if (event.defaultPrevented || event.nativeEvent.isComposing || chordOf(event.nativeEvent) !== SETTINGS_BACK_CHORD || typesText(event.target)) return;
      if (!useAppStore.getState().settingsStack.length) return;
      event.preventDefault();
      pop();
    }}
    // A mouse's back button does the same.
    onMouseUp={(event) => {
      if (event.button !== 3 || !useAppStore.getState().settingsStack.length) return;
      event.preventDefault();
      pop();
    }}>
    <nav className="settings-nav" aria-label="Settings pages">
      <div className="settings-titlebar" data-tauri-drag-region />
      <h1 id="settings-title" className="visually-hidden">Settings</h1>
      <div className="search-field settings-search">
        <SearchGlyph size={13} />
        <input ref={searchRef} spellCheck={false} autoComplete="off" aria-label="Search settings" placeholder="Search settings" value={search}
          role="combobox" aria-expanded={searching} aria-controls="settings-results" aria-autocomplete="list"
          aria-activedescendant={searching && results[activeResult] ? `settings-result-${results[activeResult].id}` : undefined}
          onChange={(event) => { setSearch(event.target.value); setActiveResult(0); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing || !searching) return;
            if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); setSearch(""); }
            else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              if (results.length) setActiveResult((index) => (index + (event.key === "ArrowDown" ? 1 : -1) + results.length) % results.length);
            } else if (event.key === "Enter") {
              event.preventDefault();
              const entry = results[activeResult] ?? results[0];
              if (entry) openResult(entry);
            }
          }} />
        {search ? <button type="button" className="search-clear" aria-label="Clear settings search" onClick={() => { setSearch(""); searchRef.current?.focus(); }}><X size={12} aria-hidden="true" /></button> : null}
      </div>
      <div className="settings-nav-scroll">
        {searching ? (
          results.length ? <ul id="settings-results" className="settings-results" role="listbox" aria-label="Matching settings">
            {results.map((entry, index) => <li key={entry.id} id={`settings-result-${entry.id}`} role="option" aria-selected={index === activeResult} className={index === activeResult ? "active" : ""} onMouseMove={() => { if (index !== activeResult) setActiveResult(index); }} onClick={() => openResult(entry)}>
              <PageIcon tab={entry.tab} />
              <span className="settings-result-copy"><span><Highlighted text={entry.title} query={search} /></span><small>{entry.page ? SETTINGS_TAB_COPY[entry.tab] : settingsEntryPath(entry)}</small></span>
            </li>)}
          </ul> : <div className="settings-search-empty" role="status">
            <strong>No results for “{search.trim()}”</strong>
            <span>Try “dark”, “api key”, “steps” or “new thread”.</span>
          </div>
        ) : SETTINGS_NAV_GROUPS.map((group, index) => <div className="settings-nav-group" key={index}>
          {group.map((item) => <div key={item} className="settings-nav-page">
            <button type="button" aria-current={tab === item ? "page" : undefined} aria-expanded={SETTINGS_OUTLINE[item] ? tab === item : undefined} className={tab === item ? "active" : ""} onClick={() => s.setSettingsOpen(true, item)}>
              <PageIcon tab={item} />
              <span>{SETTINGS_TAB_LABELS[item]}</span>
            </button>
            {SETTINGS_OUTLINE[item] ? <Collapse open={tab === item} animate={railSettled.current}>
              {() => <RailOutline tab={item} places={SETTINGS_OUTLINE[item] ?? []} stack={item === tab ? stack : []} body={bodyRef} pageKey={pageKey} onOpen={openPlace} />}
            </Collapse> : null}
          </div>)}
        </div>)}
      </div>
    </nav>
    <div className="settings-main">
      <div ref={topbarRef} className="settings-topbar" data-tauri-drag-region>
        {stack.length ? <div className="settings-way-back">
          <button type="button" className="icon-btn settings-back" aria-label={`Back to ${parentTitle}`} data-tooltip={`Back  ${backKeys}`} data-tooltip-align="start" aria-keyshortcuts={mac ? "Meta+[" : "Control+["} onClick={pop}><ChevronLeft size={16} aria-hidden="true" /></button>
          <nav className="settings-crumbs" aria-label="Breadcrumb">
            <ol>
              {[null, ...stack.slice(0, -1)].map((page, depth) => {
                const name = titleOf(page, tab);
                return <li key={`${depth}:${page ?? ""}`}>
                  <button type="button" aria-label={`Go to ${name}`} onClick={() => goBack(depth)}>{name}</button>
                  <ChevronRight size={12} aria-hidden="true" />
                </li>;
              })}
              <li aria-current="page"><span>{title}</span></li>
            </ol>
          </nav>
        </div> : <span className="settings-topbar-title" aria-hidden="true">{title}</span>}
        <button type="button" className="settings-done" aria-label="Close settings" data-tooltip="Close  Esc" data-tooltip-align="end" onClick={close}>Done</button>
      </div>
      <div ref={bodyRef} className={`settings-body settings-page-${pageTab.toLowerCase()}${pageView ? " is-sub" : ""}`} role="region" aria-labelledby="settings-page-title" tabIndex={-1} onScroll={(event) => syncScrolled(event.currentTarget.scrollTop > 40)}
        // A row's click is noted on the way down and forgotten on the way up, so a push it makes knows its row.
        onClickCapture={(event) => { clicked.current = (event.target as Element).closest?.("[data-setting]")?.getAttribute("data-setting") ?? null; }}
        onClick={() => { clicked.current = null; }}>
        <div key={pageKey} className={`settings-page is-${motion}`}>
          {hero}
          {pageTab === "General" ? <GeneralPage {...page} /> : null}
          {pageTab === "Appearance" ? <AppearancePage {...page} /> : null}
          {pageTab === "Models" ? <ModelsPage {...page} /> : null}
          {pageTab === "Permissions" ? <PermissionsPage {...page} /> : null}
          {pageTab === "Agent" ? <AgentPage {...page} /> : null}
          {pageTab === "Extensions" ? <Suspense fallback={<p className="settings-loading">Loading extensions…</p>}><ExtensionsView embedded /></Suspense> : null}
          {pageTab === "Usage" ? <Suspense fallback={<p className="settings-loading">Loading usage…</p>}><UsageView embedded actionsHost={usageActionsHost} /></Suspense> : null}
          {pageTab === "About" ? <AboutPage {...page} /> : null}
        </div>
      </div>
      {notice ? <p className="settings-notice" role="status">{notice}</p> : null}
    </div>
  </dialog>;
}

/**
 * The open page's places, under its name in the rail: its groups and its
 * sub-pages, in page order. A sub-page's place stays lit while it (or a page
 * below it) is open; on the page itself, the group in view is lit as it
 * scrolls. A group chosen here stays lit while the page glides to it.
 */
function RailOutline({ tab, places, stack, body, pageKey, onOpen }: {
  tab: SettingsTab;
  places: readonly SettingsPlace[];
  stack: string[];
  body: RefObject<HTMLDivElement | null>;
  pageKey: string;
  onOpen: (place: SettingsPlace) => void;
}) {
  const [inView, setInView] = useState<string | null>(null);
  const chosen = useRef<string | null>(null);
  const sub = stack.length ? settingsPlaceFor(tab, stack) : null;
  const onPage = !stack.length;

  useEffect(() => {
    const root = body.current;
    if (!root || !onPage) return;
    const sections = places.filter((place) => place.section);
    let frame = 0;
    const measure = () => {
      frame = 0;
      if (chosen.current) { setInView(chosen.current); return; }
      const top = root.getBoundingClientRect().top + 72;
      let current: string | null = null;
      for (const place of sections) {
        const element = root.querySelector<HTMLElement>(`[data-setting-section="${place.section}"]`);
        if (!element) continue;
        if (!current || element.getBoundingClientRect().top <= top) current = place.id;
      }
      // At the very end of the page the last group is the one in view, however short.
      if (root.scrollHeight - root.scrollTop - root.clientHeight < 2 && root.scrollTop > 0) {
        const last = [...sections].reverse().find((place) => root.querySelector(`[data-setting-section="${place.section}"]`));
        if (last) current = last.id;
      }
      setInView(current);
    };
    const schedule = () => { if (!frame) frame = window.requestAnimationFrame(measure); };
    // The user taking the scroll back ends a glide the rail started.
    const release = () => { chosen.current = null; };
    schedule();
    // The page renders a beat after the rail (useDeferredValue); measure again once it has.
    const settle = window.setTimeout(schedule, 120);
    root.addEventListener("scroll", schedule, { passive: true });
    root.addEventListener("wheel", release, { passive: true });
    root.addEventListener("pointerdown", release);
    root.addEventListener("keydown", release);
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(settle);
      root.removeEventListener("scroll", schedule);
      root.removeEventListener("wheel", release);
      root.removeEventListener("pointerdown", release);
      root.removeEventListener("keydown", release);
    };
  }, [body, places, onPage, pageKey]);

  const lit = onPage ? inView : sub;
  return <ul className="settings-outline" aria-label={`${SETTINGS_TAB_LABELS[tab]} sections`}>
    {places.map((place) => <li key={place.id}>
      <button type="button" className={lit === place.id ? "active" : ""} aria-current={lit === place.id ? (onPage ? "location" : "page") : undefined}
        onClick={() => {
          chosen.current = place.section ? place.id : null;
          if (place.section) setInView(place.id);
          onOpen(place);
        }}>
        <span>{place.title}</span>
        {place.page ? <ChevronRight size={12} aria-hidden="true" /> : null}
      </button>
    </li>)}
  </ul>;
}
