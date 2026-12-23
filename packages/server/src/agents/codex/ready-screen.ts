/**
 * Si la pantalla de Codex muestra su caja vacia, lista para recibir un mensaje
 * programado (hito 52, §10.18).
 *
 * Medido el 26-10-2026 con la 0.164, por la app y con el proveedor falso de
 * §10.11 (`medir-52.mjs`), abriendo una pestana nueva y reanudando:
 *
 * ```
 * › Ask Codex to do anything                    la caja, vacia
 *   ? for shortcuts                             el pie
 * ```
 * ```
 * ◦ Working (1s • esc to interrupt)             trabajando: la caja y el pie siguen
 * › Ask Codex to do anything
 *   ← for agents · ? for shortcuts
 * ```
 *
 *  - **Trabajando se ve la caja igual**: lo que dice que no esta libre es la
 *    linea `Working (… esc to interrupt)` de encima. Ademas, el reloj mira el
 *    turno abierto en el historial (`hasOpenTurn`): Codex no publica su estado.
 *  - **Con el daemon en frio** (§10.12) la pantalla se ve lista a los 0,4 s,
 *    pero lo que se escribe queda en la caja con "Waiting for startup · esc
 *    cancel" y Codex lo manda al terminar de arrancar: medido, llego a los 40 s.
 *    No se pierde; la confirmacion lo espera (`confirmTimeoutMs`).
 *  - **Un menu** (una aprobacion, "Approaching rate limits", §10.12) reemplaza la
 *    caja y su pie: sin "? for shortcuts" no esta lista.
 *  - **Angosto, en modo plan o con un aviso no entra "? for shortcuts"** (§10.27):
 *    con el texto de ejemplo en la caja alcanza cualquier otro pie que se conozca.
 *
 * Se mira el final de la pantalla: arriba queda lo que ya se dibujo (el banner,
 * "Resuming session…", turnos anteriores).
 */

import { bottomRows, codexBrowsing, composerFoot, composerRow } from './composer-box.js';
import { codexMenuOpen } from './menu-screen.js';
import { codexScreenStatus } from './screen-status.js';

/** Lo que dice que Codex esta ocupado, en las ultimas lineas. */
const BUSY = /esc to interrupt|Working \(|Waiting for startup|esc cancel/;
/** El pie de la caja, con la caja vacia o trabajando. */
const FOOTER = /\? for shortcuts/;
/** La caja: el simbolo con que Codex la dibuja. */
const COMPOSER = /^\s*›\s/;
/** Placeholder measured on the empty startup composer in codex-cli 0.166.0. */
const EMPTY_COMPOSER = /^\s*›\s+Ask Codex to do anything\s*$/;
/** Un comando escrito en la caja. */
const COMMAND = /^\s*›\s+\/\S/;

/** La caja con su texto de ejemplo, y debajo un pie que se conoce aunque no diga "? for shortcuts" (§10.27). */
function emptyBox(lines: readonly string[]): boolean {
  const marker = composerRow(lines);
  return EMPTY_COMPOSER.test(lines[marker] ?? '') && composerFoot(lines, marker)?.known === true;
}

export function codexReadyScreen(lines: readonly string[]): boolean {
  // Un dialogo abierto (acceso completo, un plan) no tapa la caja de abajo: lo que se escriba cae adentro.
  if (codexMenuOpen(lines) || codexBrowsing(lines)) return false;
  const tail = bottomRows(lines);
  if (tail.some((line) => BUSY.test(line))) return false;
  if (emptyBox(lines)) return true;
  const footer = tail.findIndex((line) => FOOTER.test(line));
  if (footer <= 0) return false;
  return tail.slice(0, footer).some((line) => COMPOSER.test(line));
}

/** True only when the measured composer is ready and contains no typed draft. */
export function codexEmptyComposerScreen(lines: readonly string[]): boolean {
  if (!codexReadyScreen(lines)) return false;
  return codexPermissionComposerScreen(lines);
}

/** The permissions command is also accepted while Codex is working. */
export function codexPermissionComposerScreen(lines: readonly string[], requireEmpty = true): boolean {
  if (codexMenuOpen(lines) || codexBrowsing(lines)) return false;
  const tail = bottomRows(lines);
  if (tail.some((line) => /Waiting for startup|esc cancel/.test(line))) return false;
  // Al pegar el comando, Codex reemplaza los atajos por modelo y carpeta.
  // Esa pantalla tambien acepta Enter; un dialogo sigue bloqueado.
  if (!requireEmpty) {
    const { activity } = codexScreenStatus(lines);
    // Con una linea de estado del usuario el pie no dice nada que se conozca: alcanza con ver el comando.
    if (activity === 'unknown') return COMMAND.test(lines[composerRow(lines)] ?? '');
    return (activity === 'idle' || activity === 'busy') && tail.some((line) => COMPOSER.test(line));
  }
  if (emptyBox(lines)) return true;
  const footer = tail.findIndex((line) => FOOTER.test(line));
  return footer > 0 && tail.slice(0, footer).some((line) => EMPTY_COMPOSER.test(line));
}
