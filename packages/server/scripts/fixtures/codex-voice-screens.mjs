// Pantallas y titulos de Codex 0.172.0 durante una charla en vivo (23-12-2026), leidos con el mismo emulador que la app.
// Los midieron `codex-f8-2.mjs` y `codex-titulo.mjs`, de `docs/herramientas/voice-dictation/vivo/`. Cada pantalla es su
// parte de abajo. La cuenta de la medida no llega a conectar (404): las conectadas son de `medir-conectada.mjs`, con el
// mismo Codex contra un servidor de voz en la misma PC. No se edita a mano: lo escribe `hacer-fixture-codex.mjs`.

/** La caja, sin charla y con el agente quieto. */
export const CODEX_BOX = [
  "",
  "",
  "",
  "",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts                 ⚠ 1 warning · f2 to view"
];

/** La charla recien pedida, a los 0,1 s de F8. */
export const CODEX_CALL_CONNECTING = [
  "",
  "",
  "",
  "",
  " voice ⠙ connecting                               f9 mute     /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts                 ⚠ 1 warning · f2 to view"
];

/** Lo mismo con 110 columnas, antes de que se pueda silenciar. */
export const CODEX_CALL_CONNECTING_110 = [
  "",
  "",
  "",
  "",
  " voice ⠋ connecting                                                                               /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts                                                     ⚠ 1 warning · f2 to view"
];

/** Lo mismo con 45, el ancho de un telefono. */
export const CODEX_CALL_CONNECTING_45 = [
  "  /review - review any changes and find",
  "issues",
  "",
  "",
  " voice ⠙ connecting  f9 mute     /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents      ⚠ 1 warning · f2 to view"
];

/** Lo mismo en una terminal de 8 filas, entera. */
export const CODEX_CALL_CONNECTING_LOW = [
  "",
  " voice ⠋ connecting                               f9 mute     /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts                 ⚠ 1 warning · f2 to view"
];

/** Conectada, con el microfono abierto. */
export const CODEX_CALL_CONNECTED = [
  "",
  "",
  "",
  "",
  " voice ● listening                                f9 mute     /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna default · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts"
];

/** Lo mismo con 45 columnas. */
export const CODEX_CALL_CONNECTED_45 = [
  "",
  "",
  "",
  "",
  " voice ● listening   f9 mute     /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna default · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts"
];

/** Conectada y silenciada con F9. */
export const CODEX_CALL_MUTED = [
  "",
  "",
  "",
  "",
  " voice ◌ muted                                    f9 unmute   /voice stop",
  "   mic ▁▁▁▁▁▁  codex ▁▁▁▁▁▁",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna default · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts"
];

/** Conectada, y el servidor corto la llamada. */
export const CODEX_CALL_CUT = [
  "• Voice conversation started. Use /voice mute to mute or /voice to stop.",
  "",
  "• Voice conversation ended: transport_closed",
  "",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna default fast · D:\\aw-espacios · crea la carpeta",
  "  ← for agents · ? for shortcuts"
];

/** Se corto sola al conectar: el servidor contesto 404. */
export const CODEX_CALL_FAILED = [
  "■ Voice conversation failed: http 404 Not Found: Some(\"{\\\"detail\\\":\\\"Not Found\\\"}\")",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts                                                     ⚠ 1 warning · f2 to view"
];

/** Colgada mientras conectaba. */
export const CODEX_CALL_HUNG_UP = [
  "",
  "",
  "",
  "",
  "",
  "› Ask Codex to do anything",
  "",
  "  GPT-6-Luna low · D:\\aw-espacios",
  "  ← for agents · ? for shortcuts                 ⚠ 1 warning · f2 to view"
];

/** Un permiso abierto, sin charla. */
export const CODEX_APPROVAL = [
  "• Running Set-Content -LiteralPath hola.txt -Value hi -NoNewline",
  "",
  "",
  "  Would you like to run the following command?",
  "",
  "  Environment: local",
  "",
  "  Reason: May I create hola.txt containing the word hi in the workspace?",
  "",
  "  $ Set-Content -LiteralPath hola.txt -Value hi -NoNewline",
  "",
  "",
  "› 1. Yes, proceed (y)",
  "  2. Yes, and don't ask again for commands that start with `Set-Content",
  "     -LiteralPath hola.txt -Value hi -NoNewline` (p)",
  "  3. No, and tell Codex what to do differently (esc)",
  "",
  "  Press enter to confirm or esc to cancel"
];

/** El mismo permiso con la charla abierta detras: la pantalla no la nombra en ningun lado. */
export const CODEX_APPROVAL_CALL = [
  "• Running Set-Content -LiteralPath hola.txt -Value hi -NoNewline",
  "",
  "",
  "  Would you like to run the following command?",
  "",
  "  Environment: local",
  "",
  "  Reason: May I create hola.txt containing the word hi in the workspace?",
  "",
  "  $ Set-Content -LiteralPath hola.txt -Value hi -NoNewline",
  "",
  "",
  "› 1. Yes, proceed (y)",
  "  2. Yes, and don't ask again for commands that start with `Set-Content",
  "     -LiteralPath hola.txt -Value hi -NoNewline` (p)",
  "  3. No, and tell Codex what to do differently (esc)",
  "",
  "  Press enter to confirm or esc to cancel"
];

/** El titulo de la terminal sin charla. */
export const CODEX_TITLE = "aw-espacios";

/** El titulo con el microfono escuchando. */
export const CODEX_TITLE_CALL = "● aw-espacios";

/** El titulo con un permiso abierto. */
export const CODEX_TITLE_APPROVAL = "[ ! ] Action Required | Create hola.txt with hi | aw-espacios";

/** El titulo con el permiso abierto y el microfono escuchando. */
export const CODEX_TITLE_APPROVAL_CALL = "● [ ! ] Action Required | Create hola.txt with hi | aw-espacios";
