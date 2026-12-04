export interface SettingsDraft<T extends object> {
  base: T;
  value: T;
  conflicts: Array<keyof T>;
}

const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Merge fresh saved fields without treating an old, edited field as newly confirmed. */
export function reconcileSettingsDraft<T extends object>(
  current: SettingsDraft<T> | undefined,
  incoming: T,
  acknowledged: readonly string[] = [],
): SettingsDraft<T> {
  if (!current) return { base: incoming, value: incoming, conflicts: [] };
  const base = { ...current.base }, value = { ...current.value };
  const conflicts: Array<keyof T> = [];
  for (const key of Object.keys(incoming) as Array<keyof T>) {
    if (acknowledged.includes(String(key)) || equal(current.value[key], current.base[key]) || equal(current.value[key], incoming[key])) {
      base[key] = incoming[key];
      value[key] = incoming[key];
    } else if (!equal(current.base[key], incoming[key])) {
      conflicts.push(key);
    }
  }
  return { base, value, conflicts };
}

export function settingsDraftPatch<T extends object>(draft: SettingsDraft<T> | undefined): Partial<T> {
  if (!draft) return {};
  return Object.fromEntries((Object.keys(draft.value) as Array<keyof T>)
    .filter(key => !equal(draft.value[key], draft.base[key]))
    .map(key => [key, draft.value[key]])) as Partial<T>;
}

/** A deliberate choice is required before submitting a field changed on both sides. */
export function resolveSettingsConflicts<T extends object>(draft: SettingsDraft<T>, incoming: T, keepMine: boolean): SettingsDraft<T> {
  const base = { ...draft.base }, value = { ...draft.value };
  for (const key of draft.conflicts) {
    base[key] = incoming[key];
    if (!keepMine) value[key] = incoming[key];
  }
  return { base, value, conflicts: [] };
}
