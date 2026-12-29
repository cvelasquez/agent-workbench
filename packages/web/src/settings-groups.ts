/**
 * Los grupos de Ajustes (10-12-2026, §6.32).
 *
 * Pedido del usuario: con varias CLIs instaladas, Ajustes no cabia en la
 * pantalla de una laptop, y en el telefono menos. Quedan cinco grupos que se
 * pliegan, uno abierto a la vez (con varios abiertos vuelve el desplazamiento
 * que se queria quitar), y cada encabezado dice lo que su grupo tiene elegido:
 * se ve todo sin abrir nada. "Mas" no se pliega: son dos botones.
 *
 * Lo que pide atencion (reiniciar para aplicar un cambio en las CLIs, un error
 * al guardar) va arriba, fuera de los grupos, y el aviso de reiniciar abre las
 * CLIs. El grupo abierto se recuerda con las preferencias de la ventana
 * (§6.26).
 *
 * Puro y sin DOM, para que `check-settings.mjs` lo pueda importar.
 */

import { LOCALE_NAMES, getLocale, t } from './i18n/index.js';

export const SETTINGS_GROUPS = ['appearance', 'panels', 'clis', 'scheduled', 'narrator'] as const;
export type SettingsGroup = (typeof SETTINGS_GROUPS)[number];

/** Donde se recuerda el grupo abierto, con las preferencias de la ventana. */
export const SETTINGS_GROUP_PREF = 'agent-workbench.settingsGroup';

/** Lo guardado: un grupo, o `none` si se cerro con todos plegados; null si no sirve. */
export function parseSettingsGroup(raw: string): SettingsGroup | 'none' | null {
  if (raw === 'none') return 'none';
  return (SETTINGS_GROUPS as readonly string[]).includes(raw) ? (raw as SettingsGroup) : null;
}

/**
 * El grupo abierto al abrir Ajustes: el de lo que pide atencion, si no el
 * ultimo que se uso; la primera vez, ninguno.
 */
export function initialSettingsGroup(remembered: SettingsGroup | 'none', attention: SettingsGroup | null): SettingsGroup | null {
  if (attention !== null) return attention;
  return remembered === 'none' ? null : remembered;
}

/** Uno abierto a la vez: abrir uno pliega el otro, y tocar el abierto lo pliega. */
export function toggleSettingsGroup(open: SettingsGroup | null, clicked: SettingsGroup): SettingsGroup | null {
  return open === clicked ? null : clicked;
}

/** Las partes de un resumen, sin las vacias, separadas como en el resto de la app. */
function joined(parts: readonly (string | null)[]): string {
  return parts.filter((part): part is string => part !== null && part.length > 0).join(' · ');
}

/** Apariencia: el idioma de la ventana y el tema de la terminal. */
export function appearanceSummary(terminalTheme: 'dark' | 'follow'): string {
  const terminal = t(terminalTheme === 'dark' ? 'settings.summary.terminalDark' : 'settings.summary.terminalFollow');
  return joined([LOCALE_NAMES[getLocale()], terminal]);
}

/** Paneles y consola: los paneles escondidos por su nombre, y la consola que abre una nueva (null sin servidor). */
export function panelsSummary(hiddenPanels: readonly string[], shell: string | null): string {
  const panels =
    hiddenPanels.length === 0 ? t('settings.summary.allPanels') : t('settings.summary.withoutPanels', { names: hiddenPanels.join(', ') });
  return joined([panels, shell]);
}

/** CLIs: cuantas de las instaladas se usan, la elegida por defecto, y el modelo y el esfuerzo al abrir. */
export function clisSummary(
  inUse: number,
  installed: number,
  launchChoices: readonly string[],
  defaultAgentLabel: string | null = null,
): string {
  return joined([
    installed === 0 ? null : t('settings.summary.clis', { on: inUse, total: installed }),
    defaultAgentLabel,
    launchChoices.length === 0 ? null : t('settings.summary.launch', { choices: launchChoices.join(', ') }),
  ]);
}

/** Mensajes programados: encendido o apagado. */
export function scheduledSummary(enabled: boolean): string {
  return t(enabled ? 'settings.summary.on' : 'settings.summary.off');
}

/** Narrador: la voz, como la dice su combo, y la velocidad, como la dice su fila. */
export function narratorSummary(voice: string, rate: number): string {
  return joined([voice, `${rate.toFixed(1)}×`]);
}
