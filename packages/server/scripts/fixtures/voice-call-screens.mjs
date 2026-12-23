// Pantallas de Antigravity CLI 1.6.3 durante una charla en vivo, leidas con el mismo emulador que la app
// (`createPtyScreen`, pty de 74x41). Medidas el 23-12-2026 con el banco de la app real
// (`docs/herramientas/voice-dictation/vivo/`). Cada una es la zona de la caja: desde la linea de arriba
// de su primera regla; la del permiso, desde su regla. No se edita a mano.

/** La caja, sin charla y con el agente quieto. */
export const AGY_BOX = [
  "",
  "──────────────────────────────────────────────────────────────────────────",
  ">",
  "──────────────────────────────────────────────────────────────────────────",
  "? for shortcuts                        accept-edits · Gemini Helium · high"
];

/** La charla recien pedida. */
export const AGY_CALL_STARTING = [
  "",
  "──────────────────────────────────────────────────────────────────────────",
  ">",
  "──────────────────────────────────────────────────────────────────────────",
  "  ● Live 00:00 · starting · f6 mute · esc hang up",
  "──────────────────────────────────────────────────────────────────────────",
  "? for shortcuts                        accept-edits · Gemini Helium · high"
];

/** Escuchando, con el agente quieto y la caja vacia: la CLI ofrece Esc. */
export const AGY_CALL_QUIET = [
  "",
  "──────────────────────────────────────────────────────────────────────────",
  ">",
  "──────────────────────────────────────────────────────────────────────────",
  "  ● Live 00:01 · listening · f6 mute · esc hang up",
  "──────────────────────────────────────────────────────────────────────────",
  "? for shortcuts                        accept-edits · Gemini Helium · high"
];

/** Lo mismo con algo escrito en la caja: ofrece F7. */
export const AGY_CALL_DRAFT = [
  "",
  "──────────────────────────────────────────────────────────────────────────",
  "> add a wish list",
  "──────────────────────────────────────────────────────────────────────────",
  "  ● Live 00:01 · listening · f6 mute · f7 hang up",
  "──────────────────────────────────────────────────────────────────────────",
  "                                       accept-edits · Gemini Helium · high"
];

/** Con el agente trabajando. */
export const AGY_CALL_WORKING = [
  "⡿ Loading...",
  "──────────────────────────────────────────────────────────────────────────",
  ">",
  "──────────────────────────────────────────────────────────────────────────",
  "  ● Live 00:03 · thinking · f6 mute · f7 hang up",
  "──────────────────────────────────────────────────────────────────────────",
  "esc to cancel                          accept-edits · Gemini Helium · high"
];

/** La misma charla con un permiso abierto: no la nombra en ningun lado, y sigue. */
export const AGY_CALL_PERMISSION = [
  "──────────────────────────────────────────────────────────────────────────",
  "",
  "Requesting permission for:",
  "   Get-ChildItem -Name help",
  "",
  "Run this command?",
  "> 1. Yes, run command",
  "  2. Yes, and always allow in this conversation for commands that start",
  "with 'Get-ChildItem -Name help'",
  "  3. Yes, and always allow for commands that start with 'Get-ChildItem -",
  "Name help' (Persist to settings.json)",
  "  4. No, cancel",
  "",
  "  ↑/↓ Navigate · tab Amend · ctrl+g edit/expand command · ctrl+r Review",
  "esc to cancel                          accept-edits · Gemini Helium · high"
];

/** Recien colgada. */
export const AGY_CALL_ENDED = [
  "  ⎿  Interrupted · What should Antigravity CLI do instead?",
  "──────────────────────────────────────────────────────────────────────────",
  ">",
  "──────────────────────────────────────────────────────────────────────────",
  "? for shortcuts                        accept-edits · Gemini Helium · high"
];
