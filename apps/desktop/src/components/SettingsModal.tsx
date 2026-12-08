import { lazy, Suspense, useDeferredValue, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronLeft, Contrast, Info, Layers3, LayoutGrid, ShieldCheck, X } from "lucide-react";
import { useModalDialog } from "../lib/dialogFocus";
import { describeError } from "../lib/errors";
import { settingsFields } from "../lib/settingsPersistence";
import { SETTINGS_NAV_GROUPS, SETTINGS_SUBPAGES, SETTINGS_TAB_COPY, SETTINGS_TAB_LABELS, settingsEntryPath, settingsSearch, type SettingsSearchEntry } from "../lib/settingsNav";
import { CHATGPT_PROVIDER, customProviders, providerName } from "../lib/providers";
import { useAppStore } from "../lib/store";
import type { Settings, SettingsTab } from "../lib/types";
import { MeasureGlyph, SearchGlyph, SettingsGlyph } from "./Glyph";
import { GeneralPage } from "./SettingsGeneral";
import { AppearancePage } from "./SettingsAppearance";
import { AgentPage } from "./SettingsAgent";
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
  Agent: ShieldCheck,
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
  const [flash, setFlash] = useState<string | null>(null);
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

  const tab = s.settingsTab;
  const stack = s.settingsStack;
  const view = stack.length ? stack[stack.length - 1] : null;
  // The rail moves at once; the page it opens renders a beat later, so a click
  // on a heavy page (Models, Usage) never holds up the frame that answers it.
  const pageKey = useDeferredValue(`${tab}\u0000${stack.join("\u0001")}`);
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
  const push = (page: string) => s.setSettingsStack([...useAppStore.getState().settingsStack, page]);
  const replace = (next: string[]) => s.setSettingsStack(next);
  const pop = () => s.setSettingsStack(useAppStore.getState().settingsStack.slice(0, -1));
  const close = () => { setNotice(""); s.setSettingsOpen(false); };

  const results = settingsSearch(search).slice(0, 12);
  const searching = search.trim().length > 0;
  const openResult = (entry: SettingsSearchEntry) => {
    setSearch("");
    s.setSettingsOpen(true, entry.tab, entry.stack ?? []);
    if (!entry.stack?.length) setFlash(entry.id);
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
    bodyRef.current?.scrollTo?.(0, 0);
    syncScrolled(false);
  }, [pageKey, s.settingsOpen]);

  // A search result that names a row scrolls to it, lights it briefly and puts focus on its control.
  useLayoutEffect(() => {
    if (!flash || pageView !== view || pageTab !== tab) return;
    const row = bodyRef.current?.querySelector<HTMLElement>(`[data-setting="${flash}"]`);
    if (!row) { setFlash(null); return; }
    row.scrollIntoView?.({ block: "center" });
    row.classList.add("is-flash");
    (row.matches("button") ? row : row.querySelector<HTMLElement>("button, input, textarea, [tabindex='0']"))?.focus({ preventScroll: true });
    const timer = window.setTimeout(() => { row.classList.remove("is-flash"); setFlash(null); }, 1600);
    return () => { window.clearTimeout(timer); row.classList.remove("is-flash"); };
  }, [flash, pageKey, pageView, pageTab, view, tab]);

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

  return <dialog ref={dialog} className="settings-dialog" tabIndex={-1} aria-labelledby="settings-title" aria-hidden={!s.settingsOpen} onCancel={(event) => { event.preventDefault(); close(); }} onClose={() => s.setSettingsOpen(false)}>
    <nav className="settings-nav" aria-label="Settings pages">
      <div className="settings-titlebar" data-tauri-drag-region />
      <h1 id="settings-title" className="visually-hidden">Settings</h1>
      <div className="search-field settings-search">
        <SearchGlyph size={13} />
        <input ref={searchRef} spellCheck={false} autoComplete="off" aria-label="Search settings" placeholder="Search" value={search}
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
              <span className="settings-result-copy"><span>{entry.title}</span><small>{settingsEntryPath(entry)}</small></span>
            </li>)}
          </ul> : <div className="settings-search-empty" role="status">
            <strong>No results for “{search.trim()}”</strong>
            <span>Try “dark”, “key” or “shortcut”.</span>
          </div>
        ) : SETTINGS_NAV_GROUPS.map((group, index) => <div className="settings-nav-group" key={index}>
          {group.map((item) => <button key={item} type="button" aria-current={tab === item ? "page" : undefined} className={tab === item ? "active" : ""} onClick={() => s.setSettingsOpen(true, item)}>
            <PageIcon tab={item} />
            <span>{SETTINGS_TAB_LABELS[item]}</span>
          </button>)}
        </div>)}
      </div>
    </nav>
    <div className="settings-main">
      <div ref={topbarRef} className="settings-topbar" data-tauri-drag-region>
        {stack.length ? <button type="button" className="settings-back" aria-label={`Back to ${parentTitle}`} onClick={pop}><ChevronLeft size={16} aria-hidden="true" /><span>{parentTitle}</span></button> : null}
        <span className="settings-topbar-title" aria-hidden="true">{title}</span>
        <button type="button" className="settings-done" aria-label="Close settings" data-tooltip="Close  Esc" data-tooltip-align="end" onClick={close}>Done</button>
      </div>
      <div ref={bodyRef} className={`settings-body settings-page-${pageTab.toLowerCase()}${pageView ? " is-sub" : ""}`} role="region" aria-labelledby="settings-page-title" tabIndex={-1} onScroll={(event) => syncScrolled(event.currentTarget.scrollTop > 40)}>
        <div key={pageKey} className={`settings-page is-${motion}`}>
          {hero}
          {pageTab === "General" ? <GeneralPage {...page} /> : null}
          {pageTab === "Appearance" ? <AppearancePage {...page} /> : null}
          {pageTab === "Models" ? <ModelsPage {...page} /> : null}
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
