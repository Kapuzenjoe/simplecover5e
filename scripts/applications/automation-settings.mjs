import { MODULE_ID, SETTING_KEYS } from "../config.mjs";
import { isMidiAutomation } from "../integrations/midi-qol.mjs";

import SimpleCoverBaseSettingsConfig from "./base-settings.mjs";

/**
 * A configuration form for cover automation.
 * @extends {SimpleCoverBaseSettingsConfig}
 */
export default class SimpleCoverAutomationSettingsConfig extends SimpleCoverBaseSettingsConfig {
  /** @override */
  static DEFAULT_OPTIONS = {
    window: {
      icon: "fa-solid fa-cogs",
      title: "SIMPLE_COVER_5E.Settings.AutomationMenu.Name"
    }
  };

  /** @override */
  static FIELDSETS = [
    {
      keys: [
        SETTING_KEYS.COVER_HINTS,
        SETTING_KEYS.COVER_HINTS_GM_MESSAGE,
        SETTING_KEYS.IGNORE_AOE
      ],
      legend: "SIMPLE_COVER_5E.Settings.AutomationMenu.Groups.General"
    },
    {
      keys: [
        SETTING_KEYS.ONLY_IN_COMBAT,
        SETTING_KEYS.RMV_ON_COMBAT,
        SETTING_KEYS.RMV_ON_MOVE,
        SETTING_KEYS.COVER_SCOPE
      ],
      legend: "SIMPLE_COVER_5E.Settings.AutomationMenu.Groups.Combat"
    }
  ];

  /** @inheritDoc */
  async _prepareContext(options) {
    const context = await super._prepareContext(options);

    if ( game.settings.get(MODULE_ID, SETTING_KEYS.LIBRARY_MODE) || isMidiAutomation() ) {
      context.fields = [];
      context.hint = "SIMPLE_COVER_5E.Settings.AutomationMenu.LibraryModeWarning";
    }

    return context;
  }
}
