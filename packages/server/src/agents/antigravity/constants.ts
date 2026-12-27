/**
 * Datos de compatibilidad de Antigravity CLI: el comando, los modos y los
 * nombres que usa esta app para lo suyo. Los modelos, en `models.ts`.
 *
 * Son configuracion, no marca (regla 2.3). Todo medido el 14-09-2026 contra la
 * 1.2.2, con un home falso (hito 27, paso 0), y vuelto a medir con la 1.3.6 el
 * 15-10-2026 (CLAUDE.md 12.12) y con la 1.6.1 el 20-12-2026 (§12.21): donde un
 * valor sale de la documentacion y no de una medicion, se dice.
 */

import type { PermissionMode } from '@agent-workbench/shared';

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
