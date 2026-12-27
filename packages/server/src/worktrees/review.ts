/**
 * La revisión de una rama por otro agente, y lo que se le pide al de la rama
 * (hito 49, §6.38). Puro: lo prueba `check-worktrees.mjs`.
 *
 * **Todo lo que se le manda a una CLI va en inglés**, con cualquier idioma de
 * la interfaz (§6.23, decisión del usuario del Hito 35). Medido en el paso 0:
 * Claude Code contestó la revisión en español, por las preferencias del
 * usuario, y dejó la línea del veredicto en inglés, como se le pidió.
 *
 * El veredicto se lee de **la última línea de la última respuesta** del
 * revisor. Si esa línea no es ninguna de las dos pedidas, no hay veredicto: la
 * app no adivina qué quiso decir.
 */

import type { ConversationEvent, WorktreeVerdict } from '@agent-workbench/shared';
import { samePathShape } from './checkout.js';

export const VERDICT_READY = 'Verdict: ready to integrate';
export const VERDICT_CHANGES = 'Verdict: needs changes';

/** El pedido de revisión, tal como lo ve el usuario en el diálogo antes de confirmar. */
export function reviewPrompt(branch: string, base: string): string {
  return (
    `Review the work on this branch, \`${branch}\`, against \`${base}\`. ` +
    `See it with \`git log --oneline ${base}..HEAD\` and \`git diff ${base}...HEAD\`, ` +
    'plus `git status` and `git diff` for anything not committed yet. ' +
    'Read the code around the changes as needed. Do not modify any files and do not commit. ' +
    "Look for bugs, regressions, missing or weak tests, and anything that breaks the rules in this project's CLAUDE.md or AGENTS.md. " +
    'List your findings most severe first, each with the file and line, what goes wrong and when. ' +
    `End with exactly one line: \`${VERDICT_READY}\` or \`${VERDICT_CHANGES}\`.`
  );
}

/**
 * Lo que va en el cuadro de la pestaña de la rama con "Mandar a la rama". La
 * respuesta del revisor va aparte, como ficha de texto pegado: el usuario la lee
 * y borra lo que no comparte antes de mandar.
 */
export function sendBackPrompt(): string {
  return (
    'A reviewer went over this branch and wrote the notes in the pasted text. ' +
    "Fix what you agree with, explain anything you disagree with, run the checks again, and tell me when it's done."
  );
}

/**
 * "Ponerse al día": traer la base con un rebase que hace el agente en su
 * terminal, nunca la app (decisión 2). Con los archivos que chocarían, si el
 * cálculo los dio, y con el aviso de lo que no está commiteado, que no deja
 * hacer el rebase.
 */
export function catchUpPrompt(base: string, conflicts: readonly string[], uncommitted: number): string {
  const expected = conflicts.length > 0 ? ` (expected in ${conflicts.join(', ')})` : '';
  const first = uncommitted > 0 ? 'commit or stash what is not committed yet, ' : '';
  return (
    `Bring this branch up to date with \`${base}\`: ${first}run \`git rebase ${base}\`, ` +
    `resolve any conflicts${expected}, run the checks again, and tell me when it's done.`
  );
}

/**
 * "Pedirle al agente que los commitee" (21-10-2026): lo que la rama tiene sin
 * commit no deja quitarla, y el que sabe qué es cada cambio es su agente. Puede
 * contestar que algo sobra: descartarlo lo decide el usuario, y subir la rama
 * también. Desde el 23-10-2026 le pide que deje como está lo que no va al
 * repo: perder los archivos nuevos lo ofrece el diálogo de quitar, y lo decide
 * el usuario.
 */
export function commitPrompt(files: readonly string[], count: number): string {
  const more = count > files.length ? ` and ${count - files.length} more` : '';
  return (
    `This branch folder has uncommitted changes: ${files.join(', ')}${more}. ` +
    "Commit them with a clear message. If any of them shouldn't be committed, leave it as it is and tell me which and why. Don't push."
  );
}

/**
 * Lo que git ignora y no llegó a la rama está en la carpeta principal
 * (01-12-2026, §6.38). Las reglas se copian (`CLAUDE.md`, `AGENTS.md`, la
 * memoria); lo demás, sólo lo que pida el `.worktreeinclude`. El agente no
 * tiene de dónde saberlo: la CLI le dice que es un worktree, no de cuál.
 */
const IGNORED_FILES =
  "files that git ignores and aren't here (such as .env or local docs) are there. Use them from there when you need them.";

/**
 * Para el agente de una conversación nueva en una rama aparte. Queda en el
 * cuadro, sin mandar, y el usuario escribe su pedido debajo: por eso termina en
 * una línea en blanco. `branch` es null con HEAD suelto.
 */
export function branchFolderPrompt(branch: string | null, mainRoot: string): string {
  const checkout = branch === null ? 'this project' : `the branch \`${branch}\``;
  return `This folder is a separate checkout of ${checkout}. The project's main folder is \`${mainRoot}\`: ${IGNORED_FILES}\n\n`;
}

/**
 * Para el agente de una conversación que pasó a una rama (Hito 54): de dónde
 * viene y dónde está lo que git ignora y, si el usuario lo pidió y allá quedó
 * algo, que se lleve lo suyo. Como el de arriba, sin mandar y terminado en una
 * línea en blanco.
 */
export function movedPrompt(fromFolder: string, mainRoot: string, left: { files: readonly string[]; count: number } | null): string {
  const where = samePathShape(fromFolder, mainRoot)
    ? `from \`${fromFolder}\`, the project's main folder: ${IGNORED_FILES}`
    : `from \`${fromFolder}\`. The project's main folder is \`${mainRoot}\`: ${IGNORED_FILES}`;
  const changes = left === null ? '' : `${moveChangesPrompt(fromFolder, left.files, left.count)}\n\n`;
  return `You were moved to this branch folder ${where}\n\n${changes}`;
}

/**
 * Hito 62. Para el agente de una conversación que siguió en la carpeta de su
 * base al quitar la rama (casi siempre la principal): dónde está ahora, que no
 * use las rutas de la carpeta de la rama, y si los commits de la rama están
 * ahí (`integrated`; null si no se pudo saber, y no se dice nada). En inglés,
 * como todo lo que la app le deja al agente (§6.23), sin mandar y terminado en
 * una línea en blanco.
 */
export function returnedPrompt(
  to: { folder: string; main: boolean; base: string },
  from: { folder: string; branch: string },
  integrated: boolean | null,
): string {
  const where = to.main ? `\`${to.folder}\`, the project's main folder,` : `\`${to.folder}\`, the folder of branch \`${to.base}\`,`;
  const commits =
    integrated === null
      ? ''
      : integrated
        ? ` Branch \`${from.branch}\` was merged into \`${to.base}\`, so its commits are here.`
        : ` Branch \`${from.branch}\` was not merged into \`${to.base}\`: its commits are not in this folder.`;
  return (
    `You were moved to ${where} from the separate branch folder \`${from.folder}\`. ` +
    `Don't use paths under that folder from now on.${commits}\n\n`
  );
}

/**
 * El pedido de borrar la copia de una rama en un servidor (26-12-2026), cuando
 * ya se borró en esta PC porque su base la tiene entera. **Esa base es la de
 * acá**: puede no estar subida, y entonces la copia es lo único que hay allá de
 * ese trabajo. La app no se conecta y no lo sabe con seguridad, así que se lo
 * hace mirar al agente antes de borrar, y subir la base lo decide el usuario.
 * La copia puede tener además lo que subió otra persona, y los mismos cambios
 * con otros hashes si la rama se puso al día con un rebase. `endCommit`: el
 * último commit de la rama.
 */
export function deleteRemoteCopyPrompt(
  branch: string,
  base: string,
  copy: { name: string; remote: string; host: string },
  endCommit: string,
): string {
  const remoteBase = `${copy.remote}/${base}`;
  return (
    `Branch \`${branch}\` is already merged into \`${base}\` and was deleted on this computer. ` +
    `Delete its copy on ${copy.host} (\`${copy.name}\`) too, but only if nothing is lost there:\n` +
    `1. Run \`git fetch ${copy.remote}\`.\n` +
    `2. Check that \`${remoteBase}\` contains commit \`${endCommit.slice(0, 10)}\`, the branch's last one. ` +
    `If it doesn't, don't delete anything and tell me: \`${base}\` has to be pushed first, and that's my call.\n` +
    `3. Check that \`${copy.name}\` has no work that \`${remoteBase}\` lacks. A rebase changes the commit hashes, ` +
    "so compare the changes, not the hashes. If something is missing, don't delete it and tell me what.\n" +
    `4. Run \`git push ${copy.remote} --delete ${branch}\`.`
  );
}

/**
 * "Pedirle al agente que se lleve los suyos" (Hito 54): lo que quedó sin commit
 * en la carpeta de donde salió no viaja solo. La app no sabe qué cambió cada
 * sesión; el agente sí, porque lo tiene en su conversación. Para deshacer algo
 * allá, todo lo de ese archivo tiene que ser suyo: ahí puede estar trabajando
 * otra sesión. Queda en el cuadro, sin mandar: lo manda el usuario.
 */
export function moveChangesPrompt(fromFolder: string, files: readonly string[], count: number): string {
  const more = count > files.length ? ` and ${count - files.length} more` : '';
  return (
    `\`${fromFolder}\` has uncommitted changes in: ${files.join(', ')}${more}. ` +
    'Some may be yours from this conversation and some may come from other sessions. ' +
    'Bring here only the changes you made in this conversation. ' +
    `In \`${fromFolder}\`, undo a change only if everything that changed in that file is yours; ` +
    "if a file also has changes you didn't make, leave it as it is and tell me which ones."
  );
}

/**
 * El texto de la última respuesta del agente: el último mensaje suyo con texto
 * y, hacia atrás, los que lo preceden sin herramientas de por medio (una CLI
 * escribe cada bloque de texto en una línea aparte). null si todavía no contestó.
 */
export function lastReplyText(events: readonly ConversationEvent[]): string | null {
  const textOf = (event: ConversationEvent): string =>
    event.parts
      .flatMap((part) => (part.kind === 'text' ? [part.text] : []))
      .join('\n')
      .trim();
  const hasTool = (event: ConversationEvent): boolean => event.parts.some((part) => part.kind === 'tool-call' || part.kind === 'tool-result');

  let end = events.length - 1;
  while (end >= 0) {
    const event = events[end];
    if (event !== undefined && event.role === 'assistant' && textOf(event).length > 0) break;
    end -= 1;
  }
  const last = events[end];
  if (last === undefined) return null;

  // El último texto cuenta aunque venga con una herramienta (una CLI los escribe juntos); los de antes, sólo sin ella.
  const pieces: string[] = [textOf(last)];
  for (let index = end - 1; index >= 0; index -= 1) {
    const event = events[index];
    if (event === undefined || event.role !== 'assistant' || hasTool(event)) break;
    const text = textOf(event);
    if (text.length > 0) pieces.unshift(text);
  }
  return pieces.join('\n\n');
}

/**
 * El veredicto de una respuesta: su última línea con algo, sin el marcado que
 * un agente le pone (negritas, código, un título, una viñeta) ni el punto
 * final. Las vallas de un bloque de código (```) no cuentan como línea: un
 * agente que cierra con el veredicto dentro de un bloque también lo dijo.
 */
export function readVerdict(reply: string | null): WorktreeVerdict {
  if (reply === null) return 'none';
  const lines = reply
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(```|~~~)/.test(line));
  const last = lines[lines.length - 1];
  if (last === undefined) return 'none';
  const clean = last
    .replace(/^[>#\-*+\s]+/, '')
    .replace(/[*_`]/g, '')
    .replace(/\.\s*$/, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
  if (clean === VERDICT_READY.toLowerCase()) return 'ready';
  if (clean === VERDICT_CHANGES.toLowerCase()) return 'changes';
  return 'none';
}
