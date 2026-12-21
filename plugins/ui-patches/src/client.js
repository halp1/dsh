/**
 * dsh-plugin-ui-patches, browser half: alphabetical Settings navigation.
 *
 * The Settings shell sorts its nav rows by each section's registered `order`,
 * which every plugin picks for itself. This keeps the built-in sections first
 * in their shipped order and lists every other section by its resolved label.
 *
 * The shell reads rows through `ctx.slots.entries('settings.section')` and
 * sorts the projection by `options.order`. An instance override of `entries`
 * on the shared slot registry returns copies whose order encodes the
 * alphabetical position. Labels are re-read on every projection, so a locale
 * change re-sorts. Stored entries and rendering are untouched.
 *
 * This file is the shipped artifact in the client module system's
 * closure-factory format, so no build step is needed.
 */
window.__ModuleLoader__.load({ id: 'dsh-plugin-ui-patches', factory: () => {
  'use strict';
  const module = { exports: {} };

  const SECTION_SLOT = 'settings.section';
  const BUILT_IN_SECTIONS = new Set(['account', 'general', 'models', 'plugins', 'agent-presets']);
  // Above every built-in order, so plugin sections always follow them.
  const PLUGIN_ORDER_BASE = 1000;
  const ORIGINAL = Symbol.for('cordis.original');

  function resolveLabel(label) {
    try {
      const value = typeof label === 'function' ? label() : label;
      return typeof value === 'string' ? value : '';
    } catch {
      return '';
    }
  }

  /**
   * @param {readonly any[]} entries - stored `settings.section` entries.
   * @returns {any[]} built-ins unchanged, others re-ordered by label.
   */
  function alphabetize(entries) {
    const plugins = entries
      .filter((entry) => !BUILT_IN_SECTIONS.has(entry.options?.id))
      .map((entry) => ({ entry, label: resolveLabel(entry.options?.label) }))
      .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true })
        || String(a.entry.options?.id).localeCompare(String(b.entry.options?.id)));
    const rank = new Map(plugins.map(({ entry }, index) => [entry, PLUGIN_ORDER_BASE + index]));
    return entries.map((entry) => rank.has(entry)
      ? { ...entry, options: { ...entry.options, order: rank.get(entry) } }
      : entry);
  }

  /**
   * Install the sorted view on the shared registry instance.
   * @param {any} registry - the unwrapped `slots` service.
   * @returns {() => void} restores the registry's own `entries`.
   */
  function install(registry) {
    const own = Object.getOwnPropertyDescriptor(registry, 'entries');
    const entries = registry.entries;
    Object.defineProperty(registry, 'entries', {
      configurable: true,
      writable: true,
      value(key) {
        const list = entries.call(registry, key);
        return key === SECTION_SLOT ? alphabetize(list) : list;
      },
    });
    return () => {
      if (own) Object.defineProperty(registry, 'entries', own);
      else delete registry.entries;
    };
  }

  module.exports = {
    name: 'ui-patches',
    inject: ['slots'],
    apply(ctx) {
      if (globalThis.__dshUiPatches?.sortSettingsSections !== true) return;
      const registry = ctx.slots[ORIGINAL] ?? ctx.slots;
      ctx.effect(() => install(registry), 'ui-patches: alphabetical settings sections');
    },
    alphabetize,
    install,
  };
  return module.exports;
} });
