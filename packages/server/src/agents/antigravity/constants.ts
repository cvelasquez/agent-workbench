/**
 * Datos de compatibilidad de Antigravity CLI: el comando, los modos, los
 * modelos y los nombres que usa esta app para lo suyo.
 *
 * Son configuracion, no marca (regla 2.3). Todo medido el 14-09-2026 contra la
 * 1.2.2, con un home falso (hito 27, paso 0), y vuelto a medir con la 1.3.6 el
 * 15-10-2026 (CLAUDE.md 12.12) y con la 1.6.1 el 20-12-2026 (§12.21): donde un
 * valor sale de la documentacion y no de una medicion, se dice.
 */

import type { EffortOption, ModelOption, PermissionMode } from '@agent-workbench/shared';

/** Nombre del comando en el PATH. En Windows resuelve a un `agy.exe` real. */
export const ANTIGRAVITY_COMMAND = 'agy';

/** Nombre para el usuario cuando hay mas de una CLI y para los avisos. */
export const ANTIGRAVITY_LABEL = 'Antigravity CLI';

export const ANTIGRAVITY_INSTALL_URL = 'https://antigravity.google/docs/cli/getting-started';

/**
 * Con que modo se lanza cada pestana (`--mode accept-edits`).
 *
 * Por lo mismo que Claude Code arranca en `auto` (CLAUDE.md 4.8.1): que las
 * pestanas no se frenen a preguntar por cada edicion. Los comandos siguen
 * pidiendo permiso. Medido: se aplica al lanzar y al reanudar.
 */
export const ANTIGRAVITY_LAUNCH_MODE: PermissionMode = 'acceptEdits';

/**
 * El ciclo de `shift+tab` hasta la 1.4.3, en el orden de la app.
 *
 * Medido dos vueltas desde `--mode accept-edits`: `accept-edits -> plan ->
 * default -> accept-edits`. Es el mismo ciclo de tres empezando por otro lado.
 * En la CLI `default` no tiene nombre en pantalla y `accept-edits` se escribe
 * con guion; la traduccion vive en `mode-names.ts`.
 */
export const ANTIGRAVITY_MODE_CYCLE: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan'];

/**
 * El ciclo desde la 1.4.4, que trajo el modo automatico a Windows (§12.21).
 *
 * Es lo que se puede elegir, **no una cuenta de teclas**: `auto` entra al ciclo
 * unos 4 segundos despues de abrir la CLI (medido con la 1.6.1), y segun sus
 * notas solo con Windows 11 24H2 o mas nuevo y una cuenta personal de Google. El
 * modo se cambia mirando la pantalla (`mode-screen.ts`), y si la CLI no lo
 * ofrece se dice.
 */
export const ANTIGRAVITY_AUTO_MODE_CYCLE: readonly PermissionMode[] = ['default', 'acceptEdits', 'auto', 'plan'];

const model = (value: string, label: string): ModelOption => ({
  value,
  label,
  family: label,
  long: false,
  window: null,
});

/**
 * Los modelos de `agy models`, tal cual y en su orden.
 *
 * `value` es el slug **con** el esfuerzo: medido, `/model gemini-3.8-flash`
 * falla pidiendo el esfuerzo ("available: low, medium, high") y
 * `/model gemini-3.8-flash-low` funciona. La familia es la etiqueta completa,
 * porque es lo que la CLI escribe de vuelta (en `settings.json`, en el aviso de
 * cambio de modelo del historial y en la status line): `Gemini Helium (Low)`.
 * Dos avisos: `/model` y `/effort` **guardan** el elegido como predeterminado de
 * la CLI, y la lista es la de una cuenta en una fecha. Sin ventana: la da la
 * status line.
 *
 * Re-medida con la 1.6.1 el 20-12-2026 (§12.21): de los 6 de la 1.3.6 no queda
 * ninguno, y elegirlos da `Invalid model "…" (available: …)` sin cambiar nada.
 * El slug de Hydrogen lleva un 4 que su etiqueta no dice. El binario conoce
 * otros (Gemini 4 Neon, Gemini 4 Carbon) que esta cuenta no ofrece.
 */
export const ANTIGRAVITY_MODEL_OPTIONS: readonly ModelOption[] = [
  model('gemini-helium-high', 'Gemini Helium (High)'),
  model('gemini-helium-xhigh', 'Gemini Helium (XHigh)'),
  model('gemini-helium-medium', 'Gemini Helium (Medium)'),
  model('gemini-helium-low', 'Gemini Helium (Low)'),
  model('gemini-4-hydrogen-high', 'Gemini Hydrogen (High)'),
  model('gemini-4-hydrogen-xhigh', 'Gemini Hydrogen (XHigh)'),
  model('gemini-4-hydrogen-medium', 'Gemini Hydrogen (Medium)'),
  model('gemini-4-hydrogen-low', 'Gemini Hydrogen (Low)'),
];

/**
 * Lo que acepta `/effort`. `xhigh` desde que los modelos de la lista lo tienen
 * (medido con la 1.6.1 el 20-12-2026): con los de antes lo rechazaba. `max`,
 * que `--help` tambien anuncia, lo rechazan todos.
 */
export const ANTIGRAVITY_EFFORT_OPTIONS: readonly EffortOption[] = [
  { value: 'low', label: 'Bajo' },
  { value: 'medium', label: 'Medio' },
  { value: 'high', label: 'Alto' },
  { value: 'xhigh', label: 'Muy alto' },
];

/**
 * El dialogo de confianza de una carpeta nueva, en la pantalla de la CLI.
 *
 * Medido con la 1.4.3 el 20-10-2026 (§12.14), tambien en la carpeta de una rama
 * aparte: `Do you trust the contents of this project?` y las opciones
 * `Yes, I trust this folder` (resaltada) y `No, exit`. Con el abierto, un
 * mensaje pegado no llega y el Enter que lo sigue acepta la confianza. Se busca
 * en la pantalla con los espacios normalizados: en una pty angosta la pregunta
 * se parte en dos lineas.
 */
export const ANTIGRAVITY_TRUST_DIALOG = /Do you trust the contents of this project\?|Yes, I trust this folder/;

/** El id de una conversacion: un uuid. Se valida antes de armar cualquier ruta. */
export const CONVERSATION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Nombre del script de la status line que la app escribe en su carpeta. */
export const STATUS_LINE_SCRIPT_NAME = 'antigravity-statusline.mjs';
