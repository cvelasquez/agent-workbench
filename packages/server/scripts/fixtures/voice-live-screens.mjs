// Pantallas de Claude Code 2.1.335 dictando con el microfono abierto (03-12-2026), leidas con el mismo emulador
// que la app (`createPtyScreen`): `clean` es la pantalla sin lo atenuado, `faint` solo lo atenuado (va cuando hay
// algo: la cuenta de filas escondidas de una caja que no entra) y `cursor`, donde esta. Cada una es la zona de la
// caja: la linea de arriba de su primera regla, la caja, la regla de abajo y la linea del modo. Las cortas son de una
// pty de 100x30; las LONG, de una de 80x24, cuya caja muestra 7 filas. Lo dictado es una voz sintetica leyendo
// frases escritas para la prueba; los *_TEXT son lo que la app entrego en cada corrida.
// Generado con `docs/herramientas/voice-dictation/fixtures-en-vivo.mjs`: no se edita a mano.

export const LIVE_HOLDING = {
  "clean": [
    "                                                                                ◐ medium · /effort",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle) · keep holding…"
  ],
  "cursor": {
    "row": 2,
    "before": "❯   "
  }
};

export const LIVE_LISTENING = {
  "clean": [
    "                                                                                        listening…",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ ▃",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle) · ← for agents"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ ▃"
  }
};

export const LIVE_INTERIM_FIRST = {
  "clean": [
    "                                                                                        listening…",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Hola,█",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ Hola,█"
  }
};

export const LIVE_INTERIM_LAST = {
  "clean": [
    "                                                                                        listening…",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y▃",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y▃"
  }
};

export const LIVE_TRANSCRIBING = {
  "clean": [
    "                                                                                     Transcribing…",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y 5).",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ Hola, esta es una prueba del dictado con el código nuevo. (1, 2, 3, 4 y 5)."
  }
};

export const LIVE_FINAL = {
  "clean": [
    "",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Hola, esta es una prueba del dictado con el código nuevo. 1, 2, 3, 4 y 5.",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ Hola, esta es una prueba del dictado con el código nuevo. 1, 2, 3, 4 y 5."
  }
};

export const LIVE_CLEARED = {
  "clean": [
    "                                                                      ctrl+y to paste deleted text",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ "
  }
};

export const LIVE_TRANSCRIBING_EMPTY = {
  "clean": [
    "                                                                                     Transcribing…",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle) · ← for agents"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ "
  }
};

export const LIVE_LATE_FINAL = {
  "clean": [
    "                                                                                ◐ medium · /effort",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯ Probando 1.",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ Probando 1."
  }
};

export const LIVE_SILENCE_TRANSCRIBING = {
  "clean": [
    "                                                                                     Transcribing…",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle) · ← for agents"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ "
  }
};

export const LIVE_NO_SPEECH = {
  "clean": [
    "                                                                               No speech detected.",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle) · ← for agents"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ "
  }
};

export const LIVE_LONG_RECORDING = [
  {
    "clean": [
      "                                                                    listening…",
      "────────────────────────────────────────────────────────────────────────────────",
      "❯ Frase 1. Este dictado largo tiene que pasar de las 7 filas que muestra la",
      "  caja. Frase 2. La aplicación lo va mostrando mientras hablo, aunque las",
      "  primeras filas ya no se vean. Frase 3. Al terminar se lee entero, subiendo",
      "  el cursor de a una ventana. Frase 4. Recién entonces se va hacia la caja de",
      "  la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba.",
      "  Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.▆",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "cursor": {
      "row": 8,
      "before": "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.▆"
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  caja. Frase 2. La aplicación lo va mostrando mientras hablo, aunque las",
      "  primeras filas ya no se vean. Frase 3. Al terminar se lee entero, subiendo",
      "  el cursor de a una ventana. Frase 4. Recién entonces se va hacia la caja de",
      "  la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba.",
      "  Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.",
      "  Este▇",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 1 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  Este▇"
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  primeras filas ya no se vean. Frase 3. Al terminar se lee entero, subiendo",
      "  el cursor de a una ventana. Frase 4. Recién entonces se va hacia la caja de",
      "  la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba.",
      "  Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2.▇",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 2 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  2.▇"
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  el cursor de a una ventana. Frase 4. Recién entonces se va hacia la caja de",
      "  la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba.",
      "  Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
      "  ya▃",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 3 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  ya▃"
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba.",
      "  Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
      "  ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor de a",
      "  una▃",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 4 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  una▃                                                                         "
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
      "  ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor de a",
      "  una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal.",
      "  Frase▇",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 5 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  Frase▇"
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1.",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
      "  ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor de a",
      "  una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal.",
      "  Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi",
      "  llegamos█",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 6 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  llegamos█                                                                    "
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
      "  ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor de a",
      "  una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal.",
      "  Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi",
      "  llegamos al final de la prueba. Frase 7. Una más para pasar con margen.",
      "  Frase▄",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 7 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  Frase▄"
    }
  },
  {
    "clean": [
      "                                                                    listening…",
      "───          ───────────────────────────────────────────────────────────────────",
      "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
      "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
      "  ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor de a",
      "  una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal.",
      "  Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi",
      "  llegamos al final de la prueba. Frase 7. Una más para pasar con margen.",
      "  Frase 8. Y con esta termina el dictado largo de▃",
      "────────────────────────────────────────────────────────────────────────────────",
      "",
      "  ⏸ plan mode on (shift+tab to cycle)"
    ],
    "faint": [
      "",
      "    ↑ 7 more",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      "",
      ""
    ],
    "cursor": {
      "row": 8,
      "before": "  Frase 8. Y con esta termina el dictado largo de▃"
    }
  }
];

export const LIVE_LONG_TRANSCRIBING = {
  "clean": [
    "                                                                 Transcribing…",
    "───          ───────────────────────────────────────────────────────────────────",
    "  Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase",
    "  2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas",
    "  ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor de a",
    "  una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal.",
    "  Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi",
    "  llegamos al final de la prueba. Frase 7. Una más para pasar con margen.",
    "  Frase 8. Y con esta termina el dictado largo de hoy.",
    "────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "faint": [
    "",
    "    ↑ 7 more",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    ""
  ],
  "cursor": {
    "row": 8,
    "before": "  Frase 8. Y con esta termina el dictado largo de hoy."
  }
};

export const LIVE_LONG_FINAL = {
  "clean": [
    "",
    "───          ───────────────────────────────────────────────────────────────────",
    "  dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase 2.",
    "  La aplicación lo va mostrando mientras hablo, aunque las primeras filas ya",
    "  no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor a una",
    "  ventana. Frase 4. Recién entonces se va hacia la caja de la terminal. Frase",
    "  5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi",
    "  llegamos al final de la prueba. Frase 7. Una más para pasar con margen.",
    "  Frase 8. Y con esta termina el dictado largo de hoy.",
    "────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "faint": [
    "",
    "    ↑ 7 more",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    ""
  ],
  "cursor": {
    "row": 8,
    "before": "  Frase 8. Y con esta termina el dictado largo de hoy."
  }
};

export const LIVE_LONG_MIDDLE = {
  "clean": [
    "",
    "───          ───────────────────────────────────────────────────────────────────",
    "  el cursor a una ventana. Frase 4. Recién entonces se va hacia la caja de la",
    "  terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase",
    "  6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar con",
    "  margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1. Este",
    "  dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase 2.",
    "  La aplicación lo va mostrando mientras hablo, aunque las primeras filas ya",
    "  no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor a una",
    "───          ───────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "faint": [
    "",
    "    ↑ 3 more",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "    ↓ 4 more",
    "",
    ""
  ],
  "cursor": {
    "row": 5,
    "before": "  margen. Frase 8. Y con esta termina el dictado largo"
  }
};

export const LIVE_LONG_TOP = {
  "clean": [
    "",
    "────────────────────────────────────────────────────────────────────────────────",
    "❯ Frase 1. Este dictado largo tiene que pasar de las 7 filas que muestra la",
    "  caja. Frase 2. La aplicación lo va mostrando mientras hablo, aunque las",
    "  primeras filas ya no se vean. Frase 3. Al terminar se lee entero, subiendo",
    "  el cursor a una ventana. Frase 4. Recién entonces se va hacia la caja de la",
    "  terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase",
    "  6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar con",
    "  margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1. Este",
    "───          ───────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "faint": [
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    "    ↓ 7 more",
    "",
    ""
  ],
  "cursor": {
    "row": 4,
    "before": "  primeras filas ya no se vean. Frase 3. Al terminar s"
  }
};

export const LIVE_LONG_CLEARED = {
  "clean": [
    "                                                  ctrl+y to paste deleted text",
    "────────────────────────────────────────────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────────────────────────────────────────────",
    "",
    "  ⏸ plan mode on (shift+tab to cycle)"
  ],
  "cursor": {
    "row": 2,
    "before": "❯ "
  }
};

export const LIVE_FINAL_TEXT = "Hola, esta es una prueba del dictado con el código nuevo. 1, 2, 3, 4 y 5.";

export const LIVE_LATE_FINAL_TEXT = "Probando 1.";

export const LIVE_LONG_TEXT = "Frase 1. Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase 2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor a una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar con margen. Frase 8. Y con esta termina el dictado largo de hoy. Frase 1. Este dictado largo tiene que pasar de las 7 filas que muestra la caja. Frase 2. La aplicación lo va mostrando mientras hablo, aunque las primeras filas ya no se vean. Frase 3. Al terminar se lee entero, subiendo el cursor a una ventana. Frase 4. Recién entonces se va hacia la caja de la terminal. Frase 5. Si algo no cierra, el texto se queda donde estaba. Frase 6. Ya casi llegamos al final de la prueba. Frase 7. Una más para pasar con margen. Frase 8. Y con esta termina el dictado largo de hoy.";
