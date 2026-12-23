/**
 * La charla en vivo de Codex, por lo que muestra su pantalla y el titulo de su
 * terminal (23-12-2026, §5.3.3).
 *
 * F8 la abre y la cuelga, y **con la anterior ya cortada abre otra**: colgar a
 * ciegas una que se habia caido sola dejaba el microfono abierto con el boton
 * apagado. Por eso no sale ningun F8 sin ver antes que hay una abierta.
 *
 * Medido con la 0.172 (`fixtures/codex-voice-screens.mjs`), conectando y ya
 * conectada; el panel es igual en su codigo publico de la 0.166 a la 0.180
 * (`voice_strip.rs`):
 *
 * ```
 *  voice ● listening                                f9 mute     /voice stop
 *    mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁
 *
 * › Ask Codex to do anything
 * ```
 *
 *  - **El panel** esta encima de la caja mientras conecta o esta abierta, tambien
 *    silenciada. Aparece a los 0,05 s de F8 y se va a los 0,03 s de colgar.
 *    Angosto pierde lo del medio: `/voice stop` queda siempre.
 *  - **Un permiso tapa la caja y el panel**, y F8 cuelga igual, sin contestarlo.
 *    Ahi lo dice el titulo, que empieza con `●` mientras el microfono escucha.
 *    Silenciada no lo lleva, y el usuario puede sacarlo de su titulo
 *    (`tui.terminal_title`): que falte, solo, no dice nada.
 *
 * Sin cubrir: cambiar de hilo dentro de Codex en plena charla. Sigue de fondo, y
 * ni la caja ni el titulo del otro hilo lo cuentan.
 */

import type { NativeVoiceCall } from '../adapter.js';
import { codexMenuOpen } from './menu-screen.js';

const PANEL = /^ ?voice\b.*\/voice st/;
/** Donde empieza la caja, contando desde el panel: los medidores y un renglon en blanco en el medio. */
const PANEL_REACH = 4;
const MARKER = /^\s*›(?:\s|$)/;
/** La opcion elegida de un menu tambien lleva `›`. */
const OPTION = /^\s*›\s*\d+\.\s/;
/** El pie de la caja: los atajos, o el modelo y la carpeta. Un menu lo reemplaza por el suyo. */
const FOOT = /\? for shortcuts|← for agents|\s·\s(?:[A-Za-z]:[\\/]|\/|~)/;

export const CODEX_VOICE_CALL: NativeVoiceCall = {
  isLive(lines) {
    if (codexMenuOpen(lines)) return null;
    const above = (line: string, index: number): boolean =>
      PANEL.test(line) && lines.slice(index + 1, index + 1 + PANEL_REACH).some((below) => MARKER.test(below));
    if (lines.some(above)) return true;
    let box = lines.length - 1;
    while (box >= 0 && !MARKER.test(lines[box] ?? '')) box -= 1;
    if (box < 0) return null;
    return OPTION.test(lines[box] ?? '') && !lines.slice(box + 1).some((line) => FOOT.test(line)) ? null : false;
  },
  hangUpKey: '\u001b[19~',
  openTitle: /^●(?:\s|$)/,
};
