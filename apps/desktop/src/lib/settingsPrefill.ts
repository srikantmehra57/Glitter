import { useEffect, useState } from "react";
import { useAppStore, type SettingsPrefill } from "./store";

/**
 * The draft a Settings page was opened with (a lesson's rule or diagnostic,
 * Differentiation 7.2), read once as the page mounts and then cleared, so it
 * never fills the page again on a later visit.
 */
export function useSettingsPrefill(): SettingsPrefill | null {
  const [prefill] = useState(() => useAppStore.getState().settingsPrefill);
  useEffect(() => { if (prefill) useAppStore.getState().takeSettingsPrefill(); }, [prefill]);
  return prefill;
}
