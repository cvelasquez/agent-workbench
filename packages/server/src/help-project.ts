/**
 * El proyecto de ayuda (Hito 66, §6.41): una carpeta de la app con la
 * documentacion de esta version, donde el usuario abre una conversacion con su
 * CLI y pregunta como funciona Agent Workbench.
 *
 *   <configuracion>/help/
 *     AGENTS.md, CLAUDE.md   las instrucciones del agente, con la version (E5)
 *     GUIDE.md               la guia (`help/GUIDE.md` del repositorio)
 *     docs/                  los nueve README, CHANGELOG, PRIVACY y SECURITY
 *     ui/                    los textos de la interfaz en los nueve idiomas
 *     .version               la version y la huella de lo escrito
 *
 * Reglas:
 *
 *  - **Se arma cuando se pide** (`help.open`) **y se pone al dia al arrancar si
 *    ya existe** (E7). A quien nunca abre la ayuda no se le escribe nada.
 *  - **Se reescribe solo si cambio algo**: la version o el contenido. La huella
 *    va en `.version`, que se escribe al final: un corte a mitad de camino deja
 *    la huella vieja y la proxima vez se escribe todo otra vez.
 *  - **Nunca borra nada.** Una CLI deja archivos suyos en la carpeta (Claude
 *    Code, `.claude/`), y lo que no escribio la app no es de la app.
 *  - **No sigue enlaces.** Si `help`, `help/docs`, `help/ui` o uno de los
 *    archivos es un enlace (o una union de Windows), ese archivo no se escribe:
 *    escribir a traves de el seria escribir fuera de la carpeta.
 *  - **Las fuentes son las de esta version**: en el repositorio, sus archivos;
 *    instalada, las que `scripts/build-npm.mjs` copio al paquete con
 *    `stageHelpSources`, que es la misma lista. Todo local (E9).
 */

import { createHash } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import {
  helpProjectInfo,
  isInsideHelpFolder,
  type AgentId,
  type AgentInfo,
  type HelpProjectInfo,
} from '@agent-workbench/shared';
import { writeFileAtomic } from './vault/write.js';

/** Un archivo de la carpeta: de donde sale, y donde va dentro de ella. */
export interface HelpSourceFile {
  from: string;
  /** Relativa a la carpeta de ayuda, con `/`. */
  to: string;
}

/** Las instrucciones, que se escriben dos veces: Codex, OpenCode, Antigravity y Pi leen una; Claude Code, la otra. */
export const HELP_INSTRUCTIONS = 'AGENTS.md';
export const HELP_INSTRUCTIONS_COPY = 'CLAUDE.md';
export const HELP_GUIDE = 'GUIDE.md';
/** Lo que las instrucciones cambian por la version de la app. */
export const HELP_VERSION_PLACEHOLDER = '{{version}}';
export const HELP_MARKER = '.version';

const README_PATTERN = /^README(\.[A-Za-z]{2}(-[A-Za-z]{2})?)?\.md$/;
const LOCALE_PATTERN = /^[a-z]{2}(-[A-Z]{2})?\.json$/;
const PROJECT_DOCS: readonly string[] = ['CHANGELOG.md', 'PRIVACY.md', 'SECURITY.md'];

const byTarget = (a: HelpSourceFile, b: HelpSourceFile): number => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0);

/**
 * Las fuentes en el repositorio: `help/`, los README de la raiz, los tres
 * documentos del proyecto y los textos de la interfaz. Es **la** lista: el
 * paquete se arma copiandola (`stageHelpSources`).
 */
export async function repoHelpSources(repoRoot: string): Promise<HelpSourceFile[]> {
  const files: HelpSourceFile[] = [
    { from: path.join(repoRoot, 'help', HELP_GUIDE), to: HELP_GUIDE },
    { from: path.join(repoRoot, 'help', HELP_INSTRUCTIONS), to: HELP_INSTRUCTIONS },
  ];
  for (const name of await readdir(repoRoot)) {
    if (README_PATTERN.test(name)) files.push({ from: path.join(repoRoot, name), to: `docs/${name}` });
  }
  for (const name of PROJECT_DOCS) files.push({ from: path.join(repoRoot, name), to: `docs/${name}` });
  const locales = path.join(repoRoot, 'packages', 'web', 'src', 'i18n', 'locales');
  for (const name of await readdir(locales)) {
    if (LOCALE_PATTERN.test(name)) files.push({ from: path.join(locales, name), to: `ui/${name}` });
  }
  return files.sort(byTarget);
}

/** Las fuentes dentro del paquete instalado: lo que dejo `stageHelpSources`, con la misma forma. */
export async function packagedHelpSources(stagedDir: string): Promise<HelpSourceFile[]> {
  const files: HelpSourceFile[] = [
    { from: path.join(stagedDir, HELP_GUIDE), to: HELP_GUIDE },
    { from: path.join(stagedDir, HELP_INSTRUCTIONS), to: HELP_INSTRUCTIONS },
  ];
  for (const name of await readdir(path.join(stagedDir, 'docs'))) {
    if (README_PATTERN.test(name) || PROJECT_DOCS.includes(name)) {
      files.push({ from: path.join(stagedDir, 'docs', name), to: `docs/${name}` });
    }
  }
  for (const name of await readdir(path.join(stagedDir, 'ui'))) {
    if (LOCALE_PATTERN.test(name)) files.push({ from: path.join(stagedDir, 'ui', name), to: `ui/${name}` });
  }
  return files.sort(byTarget);
}

/** Copia las fuentes del repositorio a `outDir` con la forma del paquete. La usa `build-npm.mjs`. */
export async function stageHelpSources(repoRoot: string, outDir: string): Promise<number> {
  const files = await repoHelpSources(repoRoot);
  for (const file of files) {
    const target = path.join(outDir, ...file.to.split('/'));
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(file.from, target);
  }
  return files.length;
}

/** Las instrucciones con la version de la app. */
export function helpInstructionsFor(template: string, version: string): string {
  return template.split(HELP_VERSION_PLACEHOLDER).join(version);
}

/**
 * Con que CLI se abre la ayuda (E6): la pedida o la de por defecto, si
 * arrancan en solo lectura; si no, la primera instalada que si. Solo si
 * ninguna puede (con OpenCode solo), la pedida o la de por defecto, que abre
 * como siempre y sus instrucciones le piden no tocar nada. null sin ninguna
 * instalada: el registro lo dice como siempre.
 */
export function chooseHelpAgent(
  agents: readonly AgentInfo[],
  requested: AgentId | null,
  defaultAgent: AgentId | null,
): AgentId | null {
  const installed = (id: AgentId | null): AgentInfo | null =>
    id === null ? null : (agents.find((agent) => agent.id === id && agent.available) ?? null);
  const readOnly = (agent: AgentInfo | null): boolean => agent !== null && agent.capabilities.readOnlyLaunch !== null;
  if (readOnly(installed(requested))) return requested;
  if (readOnly(installed(defaultAgent))) return defaultAgent;
  const first = agents.find((agent) => agent.available && agent.capabilities.readOnlyLaunch !== null);
  if (first !== undefined) return first.id;
  if (installed(requested) !== null) return requested;
  return defaultAgent;
}

/** Por que la carpeta no se pudo preparar. */
export class HelpProjectError extends Error {
  constructor(
    readonly reason: 'not-a-folder' | 'source-missing',
    detail: string,
  ) {
    super(detail);
  }
}

export interface HelpPrepareResult {
  /** Nada que escribir: la huella de `.version` y los archivos estaban. */
  upToDate: boolean;
  written: string[];
  /** Los que no se escribieron porque en su lugar, o en su carpeta, hay un enlace u otra cosa. */
  refused: string[];
}

export interface HelpProjectOptions {
  /** `<configuracion>/help` (`helpProjectDir()`); inyectable para las pruebas. */
  dir: string;
  /** De donde salen los archivos: `repoHelpSources` o `packagedHelpSources`. */
  sources: () => Promise<HelpSourceFile[]>;
  /** La version de la app, que va en las instrucciones y en `.version`. */
  version: string;
  platform?: string;
  log?: Pick<Console, 'warn'>;
}

type Entry = 'missing' | 'file' | 'folder' | 'other';

/** Que hay en esa ruta, **sin seguir enlaces**: un enlace o una union de Windows es `other`. */
async function entryAt(target: string): Promise<Entry> {
  try {
    const info = await lstat(target);
    if (info.isSymbolicLink()) return 'other';
    if (info.isDirectory()) return 'folder';
    return info.isFile() ? 'file' : 'other';
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
    throw error;
  }
}

export class HelpProject {
  private readonly platform: string;
  private readonly log: Pick<Console, 'warn'>;
  /** Una preparacion a la vez: dos ventanas que abren la ayuda juntas no escriben a la par. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly options: HelpProjectOptions) {
    this.platform = options.platform ?? process.platform;
    this.log = options.log ?? console;
  }

  get dir(): string {
    return this.options.dir;
  }

  /** Lo que el `hello` anuncia: la clave y la ruta. */
  info(): HelpProjectInfo {
    return helpProjectInfo(this.options.dir, this.platform);
  }

  /** true si `cwd` es la carpeta de ayuda o una de adentro: ahi se arranca en solo lectura (E6). */
  contains(cwd: string): boolean {
    return isInsideHelpFolder(cwd, this.options.dir, this.platform);
  }

  /** Al arrancar (E7): la pone al dia solo si ya existe. null si no existe. */
  async refreshIfPresent(): Promise<HelpPrepareResult | null> {
    if ((await entryAt(this.options.dir)) !== 'folder') return null;
    return this.prepare();
  }

  /** La deja lista: la crea si falta y escribe lo que cambio. */
  prepare(): Promise<HelpPrepareResult> {
    const run = this.queue.then(() => this.write());
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async outputs(): Promise<Map<string, Buffer>> {
    const outputs = new Map<string, Buffer>();
    for (const file of await this.options.sources()) {
      let content: Buffer;
      try {
        content = await readFile(file.from);
      } catch {
        throw new HelpProjectError('source-missing', file.to);
      }
      if (file.to === HELP_INSTRUCTIONS) {
        const instructions = Buffer.from(helpInstructionsFor(content.toString('utf8'), this.options.version), 'utf8');
        outputs.set(HELP_INSTRUCTIONS, instructions);
        outputs.set(HELP_INSTRUCTIONS_COPY, instructions);
      } else {
        outputs.set(file.to, content);
      }
    }
    if (!outputs.has(HELP_GUIDE)) throw new HelpProjectError('source-missing', HELP_GUIDE);
    return outputs;
  }

  /** La version y el contenido de todo, en orden: si no cambia, no se escribe nada. */
  private fingerprint(outputs: Map<string, Buffer>): string {
    const hash = createHash('sha256').update(this.options.version).update('\0');
    for (const name of [...outputs.keys()].sort()) {
      hash.update(name).update('\0').update(createHash('sha256').update(outputs.get(name)!).digest()).update('\0');
    }
    return hash.digest('hex');
  }

  private async write(): Promise<HelpPrepareResult> {
    const { dir } = this.options;
    const outputs = await this.outputs();
    const fingerprint = this.fingerprint(outputs);

    const root = await entryAt(dir);
    if (root === 'missing') await mkdir(dir, { recursive: true });
    else if (root !== 'folder') throw new HelpProjectError('not-a-folder', dir);

    const marker = path.join(dir, HELP_MARKER);
    if (await this.upToDate(marker, fingerprint, outputs)) return { upToDate: true, written: [], refused: [] };

    const written: string[] = [];
    const refused: string[] = [];
    const folders = new Map<string, boolean>();
    for (const [name, content] of [...outputs].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const parts = name.split('/');
      const folder = parts.length > 1 ? parts.slice(0, -1).join('/') : null;
      if (folder !== null) {
        let usable = folders.get(folder);
        if (usable === undefined) {
          const where = path.join(dir, ...folder.split('/'));
          const entry = await entryAt(where);
          if (entry === 'missing') await mkdir(where);
          usable = entry === 'missing' || entry === 'folder';
          folders.set(folder, usable);
        }
        if (!usable) {
          refused.push(name);
          continue;
        }
      }
      const target = path.join(dir, ...parts);
      const entry = await entryAt(target);
      if (entry !== 'missing' && entry !== 'file') {
        refused.push(name);
        continue;
      }
      await writeFileAtomic(target, content);
      written.push(name);
    }

    if (refused.length > 0) {
      // Sin huella nueva: la proxima vez se intenta otra vez.
      this.log.warn(`[help] not written, there's a link or something else in their place: ${refused.join(', ')}`);
      return { upToDate: false, written, refused };
    }
    const markerEntry = await entryAt(marker);
    if (markerEntry !== 'missing' && markerEntry !== 'file') {
      this.log.warn(`[help] ${HELP_MARKER} isn't a file: the folder will be written again next time`);
    } else {
      await writeFileAtomic(marker, `${this.options.version}\n${fingerprint}\n`);
    }
    return { upToDate: false, written, refused };
  }

  /** La huella de `.version` es esta, y cada archivo sigue ahi, como archivo. */
  private async upToDate(marker: string, fingerprint: string, outputs: Map<string, Buffer>): Promise<boolean> {
    if ((await entryAt(marker)) !== 'file') return false;
    let recorded: string;
    try {
      recorded = await readFile(marker, 'utf8');
    } catch {
      return false;
    }
    if (recorded.split(/\r?\n/)[1] !== fingerprint) return false;
    for (const name of outputs.keys()) {
      if ((await entryAt(path.join(this.options.dir, ...name.split('/')))) !== 'file') return false;
    }
    return true;
  }
}
