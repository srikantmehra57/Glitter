import { normalizeCustomCommands } from "./composerText";
import { modelLibraryMigrationFromSettings, normalizeModelLibraryMigration, type ModelLibraryMigration } from "../../../../packages/glitter-harness/src/model-library-migration";
import { normalizeHarnessLimits } from "./harnessLimits";
import { normalizeOrchestratorGoal, normalizeOrchestratorModels } from "./orchestrator";
import { normalizeHarnessRules, normalizeProtectedPaths, normalizeWorkspaceHarnessRules } from "./permissionRules";
import { normalizeHarnessHooks } from "./harnessHooks";
import { normalizeHarnessDiagnostics } from "./harnessDiagnostics";
import { normalizeWorkspaceDoneContracts } from "./doneContract";
import { normalizeHarnessFallbacks } from "./harnessFallbacks";
import { normalizeOutputStyleId, normalizeOutputStyles } from "./outputStyles";
import { normalizeStatusLineCommand, normalizeStatusLineFields } from "./statusLine";
import { normalizeShortcutOverrides } from "./shortcuts";
import { normalizeUiFont } from "./fonts";
import { normalizeTranslucency } from "./theme";
import { normalizeUpdateChannel } from "./updates";
import { DARK_INTENSITIES, DEFAULT_SETTINGS, EDITOR_CHOICES, SIDEBAR_DENSITIES, THINKING_ORBS, type Settings } from "./types";

type SettingsStore = {
  get<T>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<unknown>;
  save(): Promise<unknown>;
};

/**
 * Settings that belonged to the Muse CLI, the third-party agents the app no
 * longer runs, or the model picker's hide-everything era: the model library is
 * now what the user adds. A saved document may still hold them (an old
 * plain-text `museApiKey` among them), so they are dropped on load instead of
 * being carried forward with the other unknown keys.
 */
const RETIRED_SETTINGS = new Set(["museBin", "museApiKey", "museAuthMode", "contributorMode", "ephemeralSessions", "disableWrite", "disableShell", "sandboxNetwork", "defaultAgentId", "enabledAgents", "acpUnisolatedConsent", "hideAgentCapabilities", "suggestionsAgentId", "hiddenModels", "hiddenProviders"]);

export function settingsFields(settings: Settings): Settings {
  const { theme, uiFont, darkIntensity, accentColor, accentSidebar, sidebarTranslucency, sidebarDensity, reduceMotion, thinkingOrb, defaultModel, defaultProviderId, defaultEffort, defaultApprovalMode, harnessRules, harnessHooks, harnessDiagnostics, harnessFallbacks, leanLoop, outputStyles, outputStyleId, protectedPaths, harnessLimits, spendCapUsd, disableTerminal, notifications, editor, customCommands, suggestionsEnabled, suggestionsModelId, statusLineFields, statusLineCommand, updateChannel, dictationEnabled, shortcutOverrides, orchestratorEnabled, orchestratorGoal, orchestratorModels, workspaces } = settings;
  return { theme, uiFont: normalizeUiFont(uiFont), darkIntensity: DARK_INTENSITIES.find((level) => level === darkIntensity) ?? "mid", accentColor, accentSidebar, sidebarTranslucency: normalizeTranslucency(sidebarTranslucency), sidebarDensity: SIDEBAR_DENSITIES.find((density) => density === sidebarDensity) ?? "standard", reduceMotion: reduceMotion === true, thinkingOrb: THINKING_ORBS.find((style) => style === thinkingOrb) ?? "auto", defaultModel, defaultProviderId, modelLibraryMigration: normalizeModelLibraryMigration(settings.modelLibraryMigration), defaultEffort, defaultApprovalMode, harnessRules: normalizeHarnessRules(harnessRules), workspaceHarnessRules: normalizeWorkspaceHarnessRules(settings.workspaceHarnessRules), harnessHooks: normalizeHarnessHooks(harnessHooks), harnessDiagnostics: normalizeHarnessDiagnostics(harnessDiagnostics), workspaceDoneContracts: normalizeWorkspaceDoneContracts(settings.workspaceDoneContracts), harnessFallbacks: normalizeHarnessFallbacks(harnessFallbacks), leanLoop: leanLoop !== false, outputStyles: normalizeOutputStyles(outputStyles), outputStyleId: normalizeOutputStyleId(outputStyleId, normalizeOutputStyles(outputStyles)), protectedPaths: normalizeProtectedPaths(protectedPaths), harnessLimits: normalizeHarnessLimits(harnessLimits), spendCapUsd: Math.min(1000, Math.max(0, Math.floor(Number(spendCapUsd) || 0))), disableTerminal: disableTerminal === true, notifications: notifications ?? true, editor: editor && EDITOR_CHOICES.includes(editor) ? editor : "default", customCommands: normalizeCustomCommands(customCommands), suggestionsEnabled: suggestionsEnabled === true, statusLineFields: normalizeStatusLineFields(statusLineFields), statusLineCommand: normalizeStatusLineCommand(statusLineCommand), updateChannel: normalizeUpdateChannel(updateChannel), dictationEnabled: dictationEnabled !== false, suggestionsModelId: typeof suggestionsModelId === "string" && suggestionsModelId.trim() ? suggestionsModelId.trim() : undefined, shortcutOverrides: normalizeShortcutOverrides(shortcutOverrides), orchestratorEnabled: orchestratorEnabled === true, orchestratorGoal: normalizeOrchestratorGoal(orchestratorGoal), orchestratorModels: normalizeOrchestratorModels(orchestratorModels), workspaces };
}

export class SettingsPersistence {
  private unknownSettings: Record<string, unknown> = {};
  private migration?: ModelLibraryMigration;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private store: SettingsStore, private preserveLegacyKey?: (key: string) => Promise<void>) {}

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.then(operation);
    this.queue = next.catch(() => {});
    return next;
  }

  load(): Promise<Settings> {
    return this.serialize(async () => {
      const saved = await this.store.get<Record<string, unknown>>("settings") ?? {};
      this.migration = modelLibraryMigrationFromSettings(saved);
      this.unknownSettings = Object.fromEntries(Object.entries(saved).filter(([key]) => !(key in DEFAULT_SETTINGS) && !RETIRED_SETTINGS.has(key)));
      const legacyKey = typeof saved.museApiKey === "string" ? saved.museApiKey.trim() : "";
      if (legacyKey && legacyKey !== "••••••••") {
        try {
          if (!this.preserveLegacyKey) throw new Error("The old key could not be moved to the system keychain.");
          await this.preserveLegacyKey(legacyKey);
        } catch (error) {
          // Even a later settings save must not remove the only copy after a
          // locked or unavailable keychain prevented migration.
          this.unknownSettings.museApiKey = saved.museApiKey;
          throw error;
        }
      }
      const disableTerminal = typeof saved.disableTerminal === "boolean" ? saved.disableTerminal : saved.disableShell === true;
      const settings = settingsFields({ ...DEFAULT_SETTINGS, ...(saved as Partial<Settings>), disableTerminal, modelLibraryMigration: this.migration });
      // Rewrite once so retired keys, a plain-text key among them, leave the file.
      if (Object.keys(saved).some((key) => RETIRED_SETTINGS.has(key)) || JSON.stringify(saved.modelLibraryMigration) !== JSON.stringify(settings.modelLibraryMigration)) await this.writeSettings(settings);
      return settings;
    });
  }

  save(value: Settings): Promise<void> {
    const settings = settingsFields(value);
    return this.serialize(() => this.writeSettings(settings));
  }

  private async writeSettings(settings: Settings) {
    const migration = settings.modelLibraryMigration ?? this.migration;
    await this.store.set("settings", { ...this.unknownSettings, ...settings, modelLibraryMigration: migration });
    await this.store.save();
    this.migration = migration;
  }
}
