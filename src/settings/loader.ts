import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AutoSaveState, GlobalSettings, ProjectSettings, SettingsStore } from "./types.ts";
import { DEFAULT_SETTINGS, DEFAULT_SETTINGS_STORE } from "./defaults.ts";
import { validateSettings } from "./schema.ts";
import { ensurePrivateDirSync, writePrivateFileSync } from "../permissions.ts";

export function getSettingsFilePath(memoryDir: string): string {
  return join(memoryDir, "settings.json");
}

export function loadSettings(memoryDir?: string): SettingsStore {
  if (!memoryDir) {
    return {
      version: 1,
      global: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      projects: {},
    };
  }

  const filePath = getSettingsFilePath(memoryDir);
  if (!existsSync(filePath)) {
    return {
      version: 1,
      global: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      projects: {},
    };
  }

  try {
    const raw = readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    const parsedGlobal = parsed.global || {};
    const mergedGlobal: GlobalSettings = {
      ...DEFAULT_SETTINGS,
      ...parsedGlobal,
      retrieval: {
        ...DEFAULT_SETTINGS.retrieval,
        ...(parsedGlobal.retrieval || {}),
      },
      intelligence: {
        llm: {
          ...DEFAULT_SETTINGS.intelligence!.llm,
          ...(parsedGlobal.intelligence?.llm || {}),
        },
      },
      context: {
        ...DEFAULT_SETTINGS.context!,
        ...(parsedGlobal.context || {}),
      },
      hooks: {
        ...DEFAULT_SETTINGS.hooks!,
        ...(parsedGlobal.autoSave !== undefined ? { autoSave: parsedGlobal.autoSave } : {}),
        ...(parsedGlobal.hooks || {}),
      },
    };
    return {
      version: parsed.version || 1,
      global: mergedGlobal,
      projects: parsed.projects || {},
    };
  } catch {
    return {
      version: 1,
      global: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)),
      projects: {},
    };
  }
}

function saveSettings(store: SettingsStore, memoryDir: string): void {
  ensurePrivateDirSync(memoryDir);
  const filePath = getSettingsFilePath(memoryDir);
  writePrivateFileSync(filePath, JSON.stringify(store, null, 2), { encoding: "utf8" });
}

export function getSettings(memoryDir?: string): GlobalSettings {
  return loadSettings(memoryDir).global;
}

export function setSettings(memoryDir: string, partial: Partial<GlobalSettings>): GlobalSettings {
  const check = validateSettings(partial);
  if (!check.valid) {
    throw new Error(`Invalid settings: ${check.errors.join("; ")}`);
  }

  const store = loadSettings(memoryDir);
  const normalized: Partial<GlobalSettings> = { ...partial };
  if (normalized.autoSave !== undefined) {
    normalized.hooks = { ...store.global.hooks!, ...normalized.hooks, autoSave: normalized.autoSave };
  }
  store.global = deepMerge(store.global, normalized);
  if (normalized.hooks?.autoSave !== undefined && store.global.autoSave !== undefined) {
    store.global.autoSave = normalized.hooks.autoSave;
  }
  saveSettings(store, memoryDir);
  return store.global;
}

export function getProjectSettings(memoryDir: string, project: string): ProjectSettings {
  const store = loadSettings(memoryDir);
  const proj = store.projects[project] ?? { project };
  return { ...store.global, ...proj, project };
}

export function setProjectSettings(
  memoryDir: string,
  project: string,
  partial: Partial<ProjectSettings>,
): ProjectSettings {
  const check = validateSettings(partial as Partial<GlobalSettings>);
  if (!check.valid) {
    throw new Error(`Invalid project settings: ${check.errors.join("; ")}`);
  }

  const store = loadSettings(memoryDir);
  const existing = store.projects[project] ?? { project };
  const normalized: Partial<ProjectSettings> = { ...partial };
  if (normalized.autoSave !== undefined) {
    normalized.hooks = { ...store.global.hooks!, ...existing.hooks, ...normalized.hooks, autoSave: normalized.autoSave };
  }
  store.projects[project] = deepMerge(existing, normalized);
  saveSettings(store, memoryDir);
  return store.projects[project];
}

export function resetSettings(memoryDir: string): GlobalSettings {
  const store = loadSettings(memoryDir);
  store.global = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  saveSettings(store, memoryDir);
  return store.global;
}

export function resetProjectSettings(memoryDir: string, project: string): void {
  const store = loadSettings(memoryDir);
  delete store.projects[project];
  saveSettings(store, memoryDir);
}

export function exportSettings(memoryDir: string): string {
  const store = loadSettings(memoryDir);
  return JSON.stringify(store, null, 2);
}

export function importSettings(memoryDir: string, json: string): SettingsStore {
  const parsed = JSON.parse(json);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("Invalid settings payload: expected object");
  }

  const store = loadSettings(memoryDir);
  if (parsed.global) {
    const check = validateSettings(parsed.global);
    if (!check.valid) {
      throw new Error(`Invalid global settings in import: ${check.errors.join("; ")}`);
    }
    store.global = deepMerge(store.global, parsed.global);
  }
  if (parsed.projects && typeof parsed.projects === "object") {
    store.projects = { ...store.projects, ...parsed.projects };
  }
  saveSettings(store, memoryDir);
  return store;
}

export interface AutoSaveResolution {
  effective: AutoSaveState;
  configured: AutoSaveState;
  allowed: boolean;
  envDisabled: boolean;
}

/**
 * T-508: Resolves effective `autoSave` state.
 * `MUSE_AUTO_SAVE=0` (or false/off/no) is a hard kill-switch that repo config
 * cannot override. `"pending"` blocks auto-save until explicit TTY consent.
 */
export function resolveAutoSaveState(memoryDir?: string, project?: string): AutoSaveResolution {
  const settings = project && memoryDir ? getProjectSettings(memoryDir, project) : getSettings(memoryDir);
  const configured: AutoSaveState =
    settings.hooks?.autoSave ?? settings.autoSave ?? "pending";

  const rawEnv = (process.env.MUSE_AUTO_SAVE ?? "").trim().toLowerCase();
  if (rawEnv === "0" || rawEnv === "false" || rawEnv === "no" || rawEnv === "off") {
    return {
      effective: false,
      configured,
      allowed: false,
      envDisabled: true,
    };
  }

  return {
    effective: configured,
    configured,
    allowed: configured === true,
    envDisabled: false,
  };
}

function deepMerge<T extends Record<string, any>>(target: T, source: Partial<T>): T {
  const result = { ...target };
  for (const key of Object.keys(source)) {
    const sVal = (source as any)[key];
    const tVal = (target as any)[key];
    if (sVal !== undefined) {
      if (typeof sVal === "object" && sVal !== null && !Array.isArray(sVal) && typeof tVal === "object" && tVal !== null && !Array.isArray(tVal)) {
        (result as any)[key] = deepMerge(tVal, sVal);
      } else {
        (result as any)[key] = sVal;
      }
    }
  }
  return result;
}
