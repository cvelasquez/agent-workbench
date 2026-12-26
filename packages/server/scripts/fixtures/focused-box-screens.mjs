// La caja de Claude Code 2.1.358 con el foco en la pestana, medida el 26-12-2026 con
// `docs/herramientas/borrador-cli/medir-corte.mjs` en una pty de 110x40. Con el foco, el
// cursor va dibujado encima de la primera letra de la ayuda: en inverso y sin atenuar.
// Cada pantalla son las ultimas 10 filas, para escribirlas en el emulador de la app:
// llevan solo los dos atributos que se miran, atenuado (SGR 2) e inverso (SGR 7).
// Generado con `docs/herramientas/borrador-cli/fixtures-foco.mjs`: no se edita a mano.

/** El ancho con que se midieron. */
export const COLS = 110;

/** la caja vacia, sin ayuda. */
export const EMPTY = [
  "",
  "",
  "",
  "",
  "                                                                                          ◐ medium · /effort",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents"
];

/** despues de un error de la API (sin Internet). */
export const AFTER_ERROR = [
  "",
  "",
  "",
  "",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7mS\u001b[27m\u001b[2mend a message to try again\u001b[22m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 9% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** la misma, sin el foco. */
export const AFTER_ERROR_UNFOCUSED = [
  "",
  "",
  "",
  "",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[2mSend a message to try again\u001b[22m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 9% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** una letra escrita encima de esa ayuda. */
export const TYPED_OVER_HELP = [
  "",
  "",
  "",
  "",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ x\u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 9% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** una conversacion nueva. */
export const NEW_CONVERSATION = [
  "",
  "",
  "",
  "",
  "                                                                                             ○ low · /effort",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7mT\u001b[27m\u001b[2mry \"how do I log an error?\"\u001b[22m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · ← for agents"
];

/** una sugerencia. */
export const SUGGESTION = [
  "",
  "",
  "",
  "",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7mE\u001b[27m\u001b[2mn dos frases, que lleva la seccion de uso de un README?\u001b[22m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 9% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** la misma, sin el foco. */
export const SUGGESTION_UNFOCUSED = [
  "",
  "",
  "",
  "",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[2mEn dos frases, que lleva la seccion de uso de un README?\u001b[22m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 9% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** la sugerencia despues de Tab: ya es texto escrito. */
export const SUGGESTION_TAKEN = [
  "",
  "",
  "",
  "",
  "",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ En dos frases, que lleva la seccion de uso de un README?\u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 9% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** trabajando, con un mensaje en cola. */
export const QUEUED = [
  "",
  "",
  "",
  "✢ Herding… (0s · thinking)",
  "                                                                                          ◐ medium · /effort",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7mP\u001b[27m\u001b[2mress up to edit queued messages\u001b[22m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents"
];

/** "hola mundo" escrito, con el cursor en su primera letra. */
export const CURSOR_ON_FIRST_LETTER = [
  "",
  "",
  "",
  "",
  "                                                                                          ◐ medium · /effort",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7mh\u001b[27mola mundo",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** una sola letra escrita, con el cursor encima. */
export const CURSOR_ON_ONLY_LETTER = [
  "",
  "",
  "",
  "",
  "                                                                                          ◐ medium · /effort",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7mx\u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** un borrador apartado y la caja vacia. */
export const STASHED = [
  "",
  "",
  "",
  "",
  "                                                                                               draft stashed",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ \u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** texto en la caja y otro ya apartado. */
export const TEXT_AND_STASHED = [
  "",
  "",
  "",
  "",
  "                                                                                               draft stashed",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ borrador B: no hagas nada\u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** despues de enviar: el borrador de vuelta. */
export const RESTORED = [
  "",
  "",
  "",
  "",
  "                                                                                              draft restored",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ borrador C: no hagas nada\u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 10% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];

/** texto y otro apartado, con los dos avisos en la misma linea. */
export const TEXT_AND_STASHED_AFTER_TURN = [
  "",
  "",
  "",
  "",
  "                                                                              draft restored · draft stashed",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "❯ borrador D\u001b[7m \u001b[27m",
  "──────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  week 10% (4d 18h)",
  "  ⏵⏵ auto mode on (shift+tab to cycle)"
];
