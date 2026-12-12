/**
 * El proyecto de ayuda (Hito 66, §6.41): una carpeta de la app con la
 * documentacion de esta version, donde el usuario le pregunta a su CLI como
 * funciona Agent Workbench.
 *
 * La carpeta la elige y la arma el servidor (`help-project.ts`); el navegador
 * solo la reconoce, para nombrarla en su idioma, y la pide por `help.open`,
 * sin nombrar ninguna ruta (§2.4).
 */

import { normalizeCwdKey, relativeUnder } from './project-key.js';
import { asNonEmptyString, asRecord } from './validation.js';

/** Lo que el `hello` dice de la carpeta de ayuda. */
export interface HelpProjectInfo {
  /** `normalizeCwdKey(cwd)`, la del servidor: la de su proyecto en la barra. */
  key: string;
  /** La ruta, para lo que se dibuja mientras la pestana se abre. */
  cwd: string;
}

/** null si no es un objeto con las dos. */
export function parseHelpProjectInfo(value: unknown): HelpProjectInfo | null {
  const record = asRecord(value);
  if (record === null) return null;
  const key = asNonEmptyString(record['key']);
  const cwd = asNonEmptyString(record['cwd']);
  return key === null || cwd === null ? null : { key, cwd };
}

/** Lo que el servidor anuncia de una carpeta: su clave y la ruta. */
export function helpProjectInfo(cwd: string, platform: string): HelpProjectInfo {
  return { key: normalizeCwdKey(cwd, platform), cwd };
}

/** true si `cwd` es la carpeta de ayuda **misma**: la que se nombra en el idioma de la ventana. */
export function isHelpFolder(cwd: string, help: HelpProjectInfo | null, platform: string): boolean {
  if (help === null || cwd.length === 0) return false;
  return normalizeCwdKey(cwd, platform) === help.key;
}

/**
 * true si `cwd` es la carpeta de ayuda o una de adentro: ahi toda pestana de
 * agente arranca en solo lectura (E6), tambien una abierta en `help/docs`.
 */
export function isInsideHelpFolder(cwd: string, helpCwd: string, platform: string): boolean {
  return relativeUnder(cwd, helpCwd, platform) !== null;
}
