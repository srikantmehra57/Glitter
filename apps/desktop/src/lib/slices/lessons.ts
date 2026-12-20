// The store's correction-to-lesson ratchet (Differentiation 7.2): one offer per
// thread after a turn that acted on a correction, saving it as project memory,
// drafting a rule or diagnostic for its Settings page, and the local trend.
// One slice of `useAppStore`; the state type and shared helpers live in lib/store.ts.
import type { StoreApi } from "zustand";
import { extensionOf, recordLesson, recordStuck, ruleDraft, stuckCodes, stuckLesson, type LessonKind } from "../lessons";
import { type AppStore, scheduleMemory } from "../store";

type LessonsKeys =
  | "lessonOffers"
  | "lessonLedger"
  | "settingsPrefill"
  | "offerLesson"
  | "dismissLesson"
  | "saveLesson"
  | "draftLessonRule"
  | "draftLessonDiagnostic"
  | "takeSettingsPrefill"
  | "noteTurnStuck";

export const createLessonsSlice = (set: StoreApi<AppStore>["setState"], get: StoreApi<AppStore>["getState"]): Pick<AppStore, LessonsKeys> => ({
  lessonOffers: {},
  lessonLedger: {},
  settingsPrefill: null,

  offerLesson: (sessionId, offer) => set({ lessonOffers: { ...get().lessonOffers, [sessionId]: offer } }),

  dismissLesson: (sessionId) => {
    const offer = get().lessonOffers[sessionId];
    if (offer) set({ lessonOffers: { ...get().lessonOffers, [sessionId]: { ...offer, state: "dismissed" } } });
  },

  saveLesson: async (sessionId, lesson: { title: string; content: string; kind: LessonKind }) => {
    const offer = get().lessonOffers[sessionId];
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    if (!offer || !thread) return;
    // Saved only on the user's explicit Save, as project memory in the thread's workspace.
    await get().saveMemoryEntry({ scope: "project", kind: lesson.kind, title: lesson.title, content: lesson.content });
    set({
      lessonOffers: { ...get().lessonOffers, [sessionId]: { ...offer, state: "saved" } },
      lessonLedger: recordLesson(get().lessonLedger, thread.workspacePath, Date.now()),
    });
    scheduleMemory(get);
  },

  draftLessonRule: (sessionId) => {
    const offer = get().lessonOffers[sessionId];
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    const rule = ruleDraft(offer?.path);
    if (!thread || !rule) return;
    // The rules page shows the draft for this workspace; nothing is added until the user adds it there.
    set({ settingsPrefill: { rule: { workspacePath: thread.workspacePath, rule } }, settingsOpen: true, settingsTab: "Permissions", settingsStack: ["rules"] });
  },

  draftLessonDiagnostic: (sessionId) => {
    const extension = extensionOf(get().lessonOffers[sessionId]?.path);
    if (!extension) return;
    set({ settingsPrefill: { diagnosticExtensions: extension }, settingsOpen: true, settingsTab: "Agent", settingsStack: ["diagnostics"] });
  },

  takeSettingsPrefill: () => {
    const prefill = get().settingsPrefill;
    if (prefill) set({ settingsPrefill: null });
    return prefill;
  },

  noteTurnStuck: (sessionId, turnId) => {
    const thread = get().threads.find((item) => item.sessionId === sessionId);
    const route = thread?.routes?.[turnId];
    if (!thread || !route) return;
    const codes = stuckCodes(route.reasonCodes);
    // Every routed turn counts toward the trend, a clean one too.
    set({ lessonLedger: recordStuck(get().lessonLedger, thread.workspacePath, Date.now(), codes.length) });
    scheduleMemory(get);
    // A stuck loop the Lead's automatic consult answered is a lesson worth offering, once per turn.
    const resolved = route.reasonCodes.some((code) => code.startsWith("consult:auto:"));
    const existing = get().lessonOffers[sessionId];
    const draft = resolved ? stuckLesson(codes) : undefined;
    if (draft && existing?.turnId !== turnId) get().offerLesson(sessionId, { ...draft, turnId, state: "open" });
  },
});
