/**
 * El proyecto de ayuda en la ventana (Hito 66, §6.41): como se nombra y cuando
 * se ofrece.
 *
 * El nombre sale del idioma de la ventana y no de la carpeta (E8): la barra,
 * las pestanas, el titulo del panel y los avisos dicen "Ayuda de Agent
 * Workbench" donde dirian `help`. Para no pasar la carpeta de componente en
 * componente, el `hello` la deja aca (`rememberHelpProject`), como el idioma
 * deja el suyo a `t()`; lo demas es puro, con la carpeta como argumento.
 */

import { isHelpFolder, type HelpProjectInfo, type ProjectSummary, type TerminalDescriptor } from '@agent-workbench/shared';
import { t } from './i18n/index.js';

let known: { help: HelpProjectInfo | null; platform: string } = { help: null, platform: '' };

/** Lo que dijo el `hello` de esta conexion; null en un servidor anterior al hito 66. */
export function rememberHelpProject(help: HelpProjectInfo | null, platform: string): void {
  known = { help, platform };
}

/** "Ayuda de Agent Workbench", en el idioma de la ventana. */
export function helpProjectName(): string {
  return t('help.projectName');
}

/** El ultimo tramo de una ruta, que es el nombre de cualquier otra carpeta. */
function lastSegment(cwd: string): string {
  const parts = cwd.split(/[\\/]/).filter((part) => part.length > 0);
  return parts[parts.length - 1] ?? cwd;
}

/** El nombre de una carpeta para mostrar: el de la ayuda si es la de ayuda (E8), si no su ultimo tramo. */
export function folderLabel(cwd: string, help: HelpProjectInfo | null = known.help, platform = known.platform): string {
  return isHelpFolder(cwd, help, platform) ? helpProjectName() : lastSegment(cwd);
}

/** true si es el proyecto de la carpeta de ayuda: se nombra en el idioma de la ventana y lleva el robot de la app. */
export function isHelpProject(project: Pick<ProjectSummary, 'key'>, help: HelpProjectInfo | null = known.help): boolean {
  return help !== null && project.key === help.key;
}

/** true si `cwd` es la carpeta de ayuda segun el `hello`: `projectColor` le da el verde de la app. */
export function isKnownHelpFolder(cwd: string): boolean {
  return isHelpFolder(cwd, known.help, known.platform);
}

export interface HelpOfferInput {
  /** Lo que dijo el `hello`: null, un servidor sin ayuda. */
  help: HelpProjectInfo | null;
  /** Lo que dice Ajustes (`helpOfferDismissed`); null hasta el primer `settings.status`. */
  dismissed: boolean | null;
  projects: readonly Pick<ProjectSummary, 'key'>[];
  terminals: readonly Pick<TerminalDescriptor, 'cwd' | 'kind'>[];
  /** Hay al menos una CLI instalada: sin ninguna, no hay quien conteste. */
  cliAvailable: boolean;
  platform: string;
}

/**
 * La oferta al pie de la barra: con un servidor que tiene ayuda, una CLI que
 * conteste, sin descartar (E10) y sin el proyecto todavia, ni en la barra ni en
 * una pestana. Mientras Ajustes no contesta no se ofrece: aparecer y
 * desaparecer en el primer segundo seria peor que esperar.
 */
export function helpOfferVisible(input: HelpOfferInput): boolean {
  const { help } = input;
  if (help === null || input.dismissed !== false || !input.cliAvailable) return false;
  if (input.projects.some((project) => project.key === help.key)) return false;
  return !input.terminals.some((tab) => tab.kind === 'agent' && isHelpFolder(tab.cwd, help, input.platform));
}
