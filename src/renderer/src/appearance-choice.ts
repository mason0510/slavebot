import "@fontsource/oxanium/400.css";
import "@fontsource/oxanium/500.css";
import "@fontsource/oxanium/600.css";
import "@fontsource/oxanium/700.css";
import {
  type AppAppearancePreference,
  type AppThemePalette,
  DEFAULT_APP_APPEARANCE,
  DEFAULT_TRANSPARENT_WINDOW,
  isAppAppearance,
  isAppThemePalette,
  isBuiltinAppThemePaletteId,
  listedThemePalettes,
  sameThemePalettes,
  selectedThemePalette,
} from "@openbot/contracts/app-appearance";
import {
  type AppearanceSelectValue,
  appearanceChangeOfSelectValue,
  appearanceSelectValue,
} from "@openbot/ui/features/settings/AppearanceSelect";
import { createSignal, onSettled } from "solid-js";
import { appPort } from "./app-port";
import { syncColorScheme } from "./color-scheme";
import { applyThemePalette } from "./theme-palette";

/** One Settings control's value. Set optimistically, and reverted if main refuses the write. */
function optimisticChoice<T extends string | boolean>(initial: T, save: (next: T) => Promise<T>) {
  const [value, setValue] = createSignal<T>(() => initial);
  let confirmed = initial;
  let latestRequest = 0;
  let pending = 0;

  /** A saved value from main. A choice that is still in flight is newer, so it stays on screen. */
  function confirm(next: T): void {
    confirmed = next;
    if (pending === 0) setValue(() => next);
  }

  function change(next: T): void {
    const request = ++latestRequest;
    pending += 1;
    setValue(() => next);
    void save(next)
      .then((saved) => {
        confirmed = saved;
        if (request === latestRequest) setValue(() => saved);
      })
      .catch(() => {
        if (request === latestRequest) setValue(() => confirmed);
      })
      .finally(() => {
        pending -= 1;
      });
  }

  return { value, confirm, change };
}

function saveTheme(next: AppearanceSelectValue): Promise<AppearanceSelectValue> {
  return appPort().setAppAppearancePreference(appearanceChangeOfSelectValue(next)).then(appearanceSelectValue);
}

/** The Settings control state of the theme and of the transparent window. */
export function useAppearanceChoice() {
  const theme = optimisticChoice<AppearanceSelectValue>(DEFAULT_APP_APPEARANCE, saveTheme);
  // Each event from main carries a new array. Kobalte rebuilds its list when the options change, and
  // then reports the selected value again, so an equal list must keep the same array.
  // The four skins are always in the list. Main then adds any palette files.
  const [palettes, setPalettes] = createSignal<AppThemePalette[]>(copyPalettes(listedThemePalettes([])), {
    equals: sameThemePalettes,
  });
  const transparentWindow = optimisticChoice<boolean>(DEFAULT_TRANSPARENT_WINDOW, (next) =>
    appPort()
      .setAppAppearancePreference({ transparentWindow: next })
      .then((preference) => preference.transparentWindow),
  );
  const confirm = (preference: AppAppearancePreference) => {
    setPalettes(() => preference.palettes);
    theme.confirm(appearanceSelectValue(preference));
    transparentWindow.confirm(preference.transparentWindow);
  };

  onSettled(() => {
    void appPort()
      .getAppAppearancePreference()
      .then(confirm)
      .catch(() => undefined);
    return appPort().onAppAppearancePreference(confirm);
  });

  return {
    theme: theme.value,
    changeTheme: theme.change,
    palettes,
    transparentWindow: transparentWindow.value,
    changeTransparentWindow: transparentWindow.change,
  };
}

function copyPalettes(palettes: readonly AppThemePalette[]): AppThemePalette[] {
  return palettes.map((palette) => ({ ...palette, colors: { ...palette.colors } }));
}

/** One attribute. A second skin replaces this value, so two skin rules cannot match. */
const SKIN_ATTRIBUTE = "data-openbot-skin";

/**
 * Puts the saved choice on the document. A built-in skin is the one `data-openbot-skin` value and
 * the colors in `skins.css`. A palette file keeps the inline tokens. Anything else clears both, so
 * the light sheet and the dark sheet are never both the active palette, and no extra layer is added.
 */
function applyDocumentTheme(preference: AppAppearancePreference): void {
  const palette = selectedThemePalette(preference);
  const skin = palette !== null && isBuiltinAppThemePaletteId(palette.id) ? palette.id : null;
  const root = document.documentElement;
  if (skin === null) root.removeAttribute(SKIN_ATTRIBUTE);
  else root.setAttribute(SKIN_ATTRIBUTE, skin);
  applyThemePalette(skin === null ? palette : null);
}

/** This window's copy of the choice, so the first paint after a launch has the saved colors. */
const CACHED_APPEARANCE_KEY = "openbot.appearance";
const CACHED_TRANSPARENT_WINDOW_KEY = "openbot.transparentWindow";
/** The selected palette whole, so the first paint has its colors before main answers. */
const CACHED_THEME_PALETTE_KEY = "openbot.themePalette";

function cachedPalette(): AppThemePalette | null {
  const text = window.localStorage.getItem(CACHED_THEME_PALETTE_KEY);
  if (text === null) return null;
  try {
    const palette = JSON.parse(text);
    return isAppThemePalette(palette) ? palette : null;
  } catch {
    return null;
  }
}

/** Reading `window.localStorage` throws when the browser blocks storage, so it is read inside the guard. */
function cachedPreference(): AppAppearancePreference {
  try {
    const appearance = window.localStorage.getItem(CACHED_APPEARANCE_KEY);
    const palette = cachedPalette();
    return {
      appearance: isAppAppearance(appearance) ? appearance : DEFAULT_APP_APPEARANCE,
      transparentWindow: window.localStorage.getItem(CACHED_TRANSPARENT_WINDOW_KEY) === "true",
      palette: palette === null ? null : palette.id,
      palettes: palette === null ? [] : [palette],
    };
  } catch {
    return {
      appearance: DEFAULT_APP_APPEARANCE,
      transparentWindow: DEFAULT_TRANSPARENT_WINDOW,
      palette: null,
      palettes: [],
    };
  }
}

function cachePreference(preference: AppAppearancePreference): void {
  try {
    window.localStorage.setItem(CACHED_APPEARANCE_KEY, preference.appearance);
    window.localStorage.setItem(CACHED_TRANSPARENT_WINDOW_KEY, String(preference.transparentWindow));
    const palette = selectedThemePalette(preference);
    if (palette === null) window.localStorage.removeItem(CACHED_THEME_PALETTE_KEY);
    else window.localStorage.setItem(CACHED_THEME_PALETTE_KEY, JSON.stringify(palette));
  } catch {
    // Main's value still applies; only the next first paint can show the default.
  }
}

/**
 * Keeps a desktop window on the appearance that main keeps. The copy in browser storage gives the
 * first paint; main's value then replaces it. The Dynamic Island does not call this: it stays dark.
 * A selected theme palette gives the light or dark base, and its colors go over that base.
 * A built-in skin sets one `data-openbot-skin` value. The next choice replaces that value.
 *
 * Only the main window passes `windowGlass`: main gives the macOS blur to that window alone, so in
 * another window a transparent page would show the desktop with no blur.
 */
export function syncAppearance(options: { windowGlass?: boolean } = {}): void {
  let preference = cachedPreference();
  const scheme = syncColorScheme(() => selectedThemePalette(preference)?.scheme ?? preference.appearance);
  applyDocumentTheme(preference);
  const showGlass = () => {
    if (options.windowGlass)
      document.documentElement.toggleAttribute("data-openbot-window-glass", preference.transparentWindow);
  };
  showGlass();
  const apply = (next: AppAppearancePreference) => {
    preference = next;
    cachePreference(next);
    scheme.refresh();
    applyDocumentTheme(next);
    showGlass();
  };
  void appPort()
    .getAppAppearancePreference()
    .then(apply)
    .catch(() => undefined);
  appPort().onAppAppearancePreference(apply);
}
