// El menu nuevo de AskUserQuestion de Claude Code (de la 2.1.351 a la 2.1.358), leido con
// el mismo emulador que la app (`@xterm/headless`, como `pty-screen.ts`). Medido el
// 26-12-2026 con `docs/herramientas/claude-preguntas/medir-ask.mjs` (§5.5.4). Cada
// pantalla va desde la raya del menu hasta el final, sin los espacios del final.
// `INPUTS` es lo que se le pidio preguntar, y lo que quedo en el historial al contestar.
// Generado por `fixture-ask.mjs`: no se edita a mano.

/** tres opciones con descripcion (120x40). */
export const BASIC_OPEN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Base",
  "",
  "  ¿Qué base de datos usamos para el módulo de reportes?",
  "  ❯ 1. PostgreSQL",
  "       La que ya usa el resto del sistema.",
  "    2. SQLite",
  "       Un archivo local, sin servidor.",
  "    3. DuckDB",
  "       Columnar, rápida para análisis.",
  "    4. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** la misma, con la marca en la segunda (flecha abajo) (120x40). */
export const BASIC_MOVED = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Base",
  "",
  "  ¿Qué base de datos usamos para el módulo de reportes?",
  "    1. PostgreSQL",
  "       La que ya usa el resto del sistema.",
  "  ❯ 2. SQLite",
  "       Un archivo local, sin servidor.",
  "    3. DuckDB",
  "       Columnar, rápida para análisis.",
  "    4. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** pregunta larga, con la barra, y cuatro opciones de descripcion larga (120x40). */
export const LONG_OPEN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Migración",
  "",
  "  │ Antes de seguir con la migración necesito saber cómo quieres manejar los datos viejos del módulo de reportes,",
  "  │ porque hay tablas que ya no se usan desde la versión 2 y otras que todavía alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el orden de los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "  ❯ 1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya no se usan, y las viejas quedan archivadas en",
  "       un respaldo comprimido por si alguien las necesita después; es lo más seguro pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o proceso, y las demás se borran después de un",
  "       respaldo; tarda la mitad pero hay que confirmar la lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el anterior y los tableros siguen leyendo de ahí",
  "       hasta que alguien decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de mantenimiento cuando el área de ventas confirme",
  "       qué tableros siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "    5. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** la misma, con la marca en la respuesta propia (120x40). */
export const LONG_OWN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Migración",
  "",
  "  │ Antes de seguir con la migración necesito saber cómo quieres manejar los datos viejos del módulo de reportes,",
  "  │ porque hay tablas que ya no se usan desde la versión 2 y otras que todavía alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el orden de los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "    1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya no se usan, y las viejas quedan archivadas en",
  "       un respaldo comprimido por si alguien las necesita después; es lo más seguro pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o proceso, y las demás se borran después de un",
  "       respaldo; tarda la mitad pero hay que confirmar la lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el anterior y los tableros siguen leyendo de ahí",
  "       hasta que alguien decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de mantenimiento cuando el área de ventas confirme",
  "       qué tableros siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "  ❯ 5. Type something else",
  "",
  "  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel",
];

/** y con texto escrito ahi (120x40). */
export const LONG_OWN_TYPED = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Migración",
  "",
  "  │ Antes de seguir con la migración necesito saber cómo quieres manejar los datos viejos del módulo de reportes,",
  "  │ porque hay tablas que ya no se usan desde la versión 2 y otras que todavía alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el orden de los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "    1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya no se usan, y las viejas quedan archivadas en",
  "       un respaldo comprimido por si alguien las necesita después; es lo más seguro pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o proceso, y las demás se borran después de un",
  "       respaldo; tarda la mitad pero hay que confirmar la lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el anterior y los tableros siguen leyendo de ahí",
  "       hasta que alguien decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de mantenimiento cuando el área de ventas confirme",
  "       qué tableros siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "  ❯ 5. Respuesta de prueba: no hagas nada, responde ok",
  "",
  "  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel",
];

/** markdown sin dibujar, y etiquetas que parecen numeros (120x40). */
export const MARKDOWN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Primer paso",
  "",
  "  ¿Cuál de estos **pasos** hago primero con `pnpm`?",
  "  ❯ 1. 1. Instalar",
  "       2. Después, compilar con `pnpm build`.",
  "    2. Compilar 2 veces",
  "       **Primero** typecheck, luego build.",
  "    3. Nada",
  "       Esperar.",
  "    4. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** un salto de linea en la pregunta y opciones sin descripcion (120x40). */
export const NEWLINE = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Puerto",
  "",
  "  │ Encontré dos configuraciones distintas.",
  "  │ La del proyecto usa el puerto 3000 y la global el 8080. ¿Cuál dejo?",
  "  ❯ 1. 3000",
  "    2. 8080",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** letras y un numero escritos en la respuesta propia: el numero es texto (120x40). */
export const FOUR_TYPED = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Fecha",
  "",
  "  ¿Qué formato uso para la fecha?",
  "    1. ISO",
  "       2026-10-23",
  "    2. Latina",
  "       23-10-2026",
  "    3. Larga",
  "       23 de octubre de 2026",
  "    4. Relativa",
  "       hace 2 días",
  "  ❯ 5. abc2",
  "",
  "  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel",
];

/** opcion multiple (120x40). */
export const MULTI_OPEN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "       Submit",
  "",
  "  ↑/↓ to navigate · space to toggle · esc to cancel",
];

/** dos casillas marcadas (120x40). */
export const MULTI_CHECKED = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [✔] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [✔] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "       Submit",
  "",
  "  ↑/↓ to navigate · space to toggle · esc to cancel",
];

/** y la marca en Submit (Tab) (120x40). */
export const MULTI_ON_SUBMIT = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "    1. [✔] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [✔] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "  ❯    Submit",
  "",
  "  ↑/↓ to navigate · enter to confirm · esc to cancel",
];

/** solo la casilla de la respuesta propia marcada (120x40). */
export const MULTI_OWN_CHECKED = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [✔] Type something else",
  "       Submit",
  "",
  "  ↑/↓ to navigate · space to toggle · esc to cancel",
];

/** la respuesta propia escrita, y la marca en Submit (120x40). */
export const MULTI_OWN_ON_SUBMIT = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "    1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [✔] Respuesta de prueba: no hagas nada, responde ok",
  "  ❯    Submit",
  "",
  "  ↑/↓ to navigate · enter to confirm · esc to cancel",
];

/** dos preguntas: la primera (120x40). */
export const TWO_OPEN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask  Lenguaje   Pruebas   Submit",
  "",
  "  ¿Qué lenguaje usamos?",
  "  ❯ 1. TypeScript",
  "       Tipado estático.",
  "    2. Python",
  "       Rápido de escribir.",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel",
];

/** dos preguntas: la segunda, con la primera contestada (120x40). */
export const TWO_SECOND = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask  Lenguaje ✔   Pruebas   Submit",
  "",
  "  ¿Qué framework de pruebas?",
  "  ❯ 1. Vitest",
  "       Rápido, compatible con Vite.",
  "    2. Jest",
  "       El clásico.",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel",
];

/** dos preguntas: el resumen (120x40). */
export const TWO_REVIEW = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask  Lenguaje ✔   Pruebas ✔   Submit",
  "",
  "  Lenguaje:  TypeScript",
  "  Pruebas:   Jest",
  "",
  "  ❯ 1. Submit answers",
  "    2. Cancel",
  "",
  "  ↑/↓ to navigate · ←/→ to switch · enter to select · esc to cancel",
  "",
];

/** dos preguntas, con la marca en la respuesta propia: el pie no dice que hay otra (120x40). */
export const TWO_OWN = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask  Lenguaje   Pruebas   Submit",
  "",
  "  ¿Qué lenguaje usamos?",
  "    1. TypeScript",
  "       Tipado estático.",
  "    2. Python",
  "       Rápido de escribir.",
  "  ❯ 3. Type something else",
  "",
  "  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel",
];

/** dos preguntas, la primera de opcion multiple (120x40). */
export const TWO_MULTI = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask  Revisión   Lenguaje   Submit",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "       Next",
  "",
  "  ↑/↓ to navigate · ←/→ to switch · space to toggle · esc to cancel",
];

/** la larga en 74 columnas (74x40). */
export const LONG_74 = [
  "──────────────────────────────────────────────────────────────────────────",
  "  Ask · Migración",
  "",
  "  │ Antes de seguir con la migración necesito saber cómo quieres manejar",
  "  │ los datos viejos del módulo de reportes, porque hay tablas que ya",
  "  │ no se usan desde la versión 2 y otras que todavía alimentan los",
  "  │ tableros del área de ventas; según lo que elijas cambia el orden de",
  "  │ los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "  ❯ 1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya",
  "       no se usan, y las viejas quedan archivadas en un respaldo",
  "       comprimido por si alguien las necesita después; es lo más seguro",
  "       pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o",
  "       proceso, y las demás se borran después de un respaldo; tarda la",
  "       mitad pero hay que confirmar la lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el",
  "       anterior y los tableros siguen leyendo de ahí hasta que alguien",
  "       decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de",
  "       mantenimiento cuando el área de ventas confirme qué tableros",
  "       siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "    5. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** y con la marca en la respuesta propia: el pie pierde las flechas (74x40). */
export const LONG_74_OWN = [
  "──────────────────────────────────────────────────────────────────────────",
  "  Ask · Migración",
  "",
  "  │ Antes de seguir con la migración necesito saber cómo quieres manejar",
  "  │ los datos viejos del módulo de reportes, porque hay tablas que ya",
  "  │ no se usan desde la versión 2 y otras que todavía alimentan los",
  "  │ tableros del área de ventas; según lo que elijas cambia el orden de",
  "  │ los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "    1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya",
  "       no se usan, y las viejas quedan archivadas en un respaldo",
  "       comprimido por si alguien las necesita después; es lo más seguro",
  "       pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o",
  "       proceso, y las demás se borran después de un respaldo; tarda la",
  "       mitad pero hay que confirmar la lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el",
  "       anterior y los tableros siguen leyendo de ahí hasta que alguien",
  "       decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de",
  "       mantenimiento cuando el área de ventas confirme qué tableros",
  "       siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "  ❯ 5. Type something else",
  "",
  "  enter to submit · ctrl+g to edit in Notepad · esc to cancel",
];

/** etiquetas largas, enteras en 74 columnas (74x40). */
export const LABELS_74 = [
  "──────────────────────────────────────────────────────────────────────────",
  "  Ask · Rama",
  "",
  "  ¿Qué hago con la rama vieja?",
  "  ❯ 1. Borrarla del remoto y también de la copia local",
  "       No queda nada.",
  "    2. Archivarla con una etiqueta antes de borrarla",
  "       Se puede volver.",
  "    3. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** cuatro opciones cortas en 74x24: entran (74x24). */
export const FOUR_74 = [
  "──────────────────────────────────────────────────────────────────────────",
  "  Ask · Fecha",
  "",
  "  ¿Qué formato uso para la fecha?",
  "  ❯ 1. ISO",
  "       2026-10-23",
  "    2. Latina",
  "       23-10-2026",
  "    3. Larga",
  "       23 de octubre de 2026",
  "    4. Relativa",
  "       hace 2 días",
  "    5. Type something else",
  "",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** opcion multiple con la marca en la segunda (74x40). */
export const MULTI_MOVED_74 = [
  "──────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "    1. [ ] Servidor",
  "           El código de Node.",
  "  ❯ 2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "       Submit",
  "",
  "  ↑/↓ to navigate · space to toggle · esc to cancel",
];

/** opcion multiple con texto en la respuesta propia (74x40). */
export const MULTI_OWN_TYPED_74 = [
  "──────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "    1. [✔] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "  ❯ 4. [✔] Respuesta de prueba: no hagas nada, responde ok",
  "       Submit",
  "",
  "  enter to confirm · ctrl+g to edit in Notepad · esc to cancel",
];

/** la basica en 45 columnas (45x40). */
export const BASIC_45 = [
  "─────────────────────────────────────────────",
  "  Ask · Base",
  "",
  "  │ ¿Qué base de datos usamos para el",
  "  │ módulo de reportes?",
  "  ❯ 1. PostgreSQL",
  "       La que ya usa el resto del sistema.",
  "    2. SQLite",
  "       Un archivo local, sin servidor.",
  "    3. DuckDB",
  "       Columnar, rápida para análisis.",
  "    4. Type something else",
  "",
  "  enter to select · esc to cancel",
];

/** opcion multiple en 45 columnas (45x40). */
export const MULTI_45 = [
  "─────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "       Submit",
  "",
  "  space to toggle · esc to cancel",
];

/** y con la marca en Submit (45x40). */
export const MULTI_45_ON_SUBMIT = [
  "─────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "    1. [✔] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [✔] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "  ❯    Submit",
  "",
  "  enter to confirm · esc to cancel",
];

/** markdown en 45 columnas (45x40). */
export const MARKDOWN_45 = [
  "─────────────────────────────────────────────",
  "  Ask · Primer paso",
  "",
  "  │ ¿Cuál de estos **pasos** hago primero",
  "  │ con `pnpm`?",
  "  ❯ 1. 1. Instalar",
  "       2. Después, compilar con `pnpm",
  "       build`.",
  "    2. Compilar 2 veces",
  "       **Primero** typecheck, luego build.",
  "    3. Nada",
  "       Esperar.",
  "    4. Type something else",
  "",
  "  enter to select · esc to cancel",
];

/** etiquetas largas partidas en 45 columnas (45x40). */
export const LABELS_45 = [
  "─────────────────────────────────────────────",
  "  Ask · Rama",
  "",
  "  ¿Qué hago con la rama vieja?",
  "  ❯ 1. Borrarla del remoto y también de la",
  "       copia local",
  "       No queda nada.",
  "    2. Archivarla con una etiqueta antes de",
  "       borrarla",
  "       Se puede volver.",
  "    3. Type something else",
  "",
  "  enter to select · esc to cancel",
];

/** opcion multiple con etiquetas partidas (45x40). */
export const MULTI_LABELS_45 = [
  "─────────────────────────────────────────────",
  "  Ask · Ramas",
  "",
  "  ¿Qué hago con las ramas viejas?",
  "  ❯ 1. [ ] Borrarlas del remoto y también",
  "           de la copia local",
  "           No queda nada.",
  "    2. [ ] Archivarlas con una etiqueta",
  "           antes de borrarlas",
  "           Se puede volver.",
  "    3. [ ] Type something else",
  "       Submit",
  "",
  "  space to toggle · esc to cancel",
];

/** dos preguntas en 45 columnas: el pie es el de una (45x40). */
export const TWO_45 = [
  "─────────────────────────────────────────────",
  "  Ask  Lenguaje   Revisión   Submit",
  "",
  "  ¿Qué lenguaje usamos?",
  "  ❯ 1. TypeScript",
  "       Tipado estático.",
  "    2. Python",
  "       Rápido de escribir.",
  "    3. Type something else",
  "",
  "  enter to select · esc to cancel",
];

/** la segunda, de opcion multiple (45x40). */
export const TWO_45_MULTI = [
  "─────────────────────────────────────────────",
  "  Ask  Lenguaje ✔   Revisión   Submit",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "    3. [ ] Android",
  "           La app del teléfono.",
  "    4. [ ] Type something else",
  "       Next",
  "",
  "  space to toggle · esc to cancel",
];

/** y el resumen (45x40). */
export const TWO_45_REVIEW = [
  "─────────────────────────────────────────────",
  "  Ask  Lenguaje ✔   Revisión ✔   Submit",
  "",
  "  Lenguaje:  Python",
  "  Revisión:  Servidor, Android",
  "",
  "  ❯ 1. Submit answers",
  "    2. Cancel",
  "",
  "  enter to select · esc to cancel",
  "",
  "",
  "",
  "",
];

/** la larga no entra: se corrio y falta el principio (45x40). */
export const CUT_LONG_45 = [
  "  │ necesito saber cómo quieres manejar los",
  "  │ datos viejos del módulo de reportes,",
  "  │ porque hay tablas que ya no se usan",
  "  │ desde la versión 2 y otras que todavía",
  "  │ alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el",
  "  │ orden de los pasos y cuánto tiempo va a",
  "  │ estar el sistema en mantenimiento esta",
  "  │ noche.",
  "  ❯ 1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al",
  "       esquema nuevo, incluidas las que ya",
  "       no se usan, y las viejas quedan",
  "       archivadas en un respaldo comprimido",
  "       por si alguien las necesita",
  "       después; es lo más seguro pero",
  "       también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que",
  "       hoy alimentan algún tablero o",
  "       proceso, y las demás se borran",
  "       después de un respaldo; tarda la",
  "       mitad pero hay que confirmar la",
  "       lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el",
  "       esquema nuevo convive con el",
  "       anterior y los tableros siguen",
  "       leyendo de ahí hasta que alguien",
  "       decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y",
  "       se agenda otra ventana de",
  "       mantenimiento cuando el área de",
  "       ventas confirme qué tableros siguen",
  "       vivos y cuáles se pueden apagar sin",
  "       avisar a nadie más.",
  "    5. Type something else",
  " ↑ 4 more lines",
  "  enter to select · esc to cancel",
];

/** y con la marca en la respuesta propia: el pie en dos lineas (45x40). */
export const CUT_LONG_45_OWN = [
  "  │ datos viejos del módulo de reportes,",
  "  │ porque hay tablas que ya no se usan",
  "  │ desde la versión 2 y otras que todavía",
  "  │ alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el",
  "  │ orden de los pasos y cuánto tiempo va a",
  "  │ estar el sistema en mantenimiento esta",
  "  │ noche.",
  "    1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al",
  "       esquema nuevo, incluidas las que ya",
  "       no se usan, y las viejas quedan",
  "       archivadas en un respaldo comprimido",
  "       por si alguien las necesita",
  "       después; es lo más seguro pero",
  "       también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que",
  "       hoy alimentan algún tablero o",
  "       proceso, y las demás se borran",
  "       después de un respaldo; tarda la",
  "       mitad pero hay que confirmar la",
  "       lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el",
  "       esquema nuevo convive con el",
  "       anterior y los tableros siguen",
  "       leyendo de ahí hasta que alguien",
  "       decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y",
  "       se agenda otra ventana de",
  "       mantenimiento cuando el área de",
  "       ventas confirme qué tableros siguen",
  "       vivos y cuáles se pueden apagar sin",
  "       avisar a nadie más.",
  "  ❯ 5. Type something else",
  " ↑ 5 more lines",
  "  enter to submit · ctrl+g to edit in",
  "  Notepad · esc to cancel",
];

/** la larga en 74x24: falta el principio (74x24). */
export const CUT_LONG_74 = [
  "  │ no se usan desde la versión 2 y otras que todavía alimentan los",
  "  │ tableros del área de ventas; según lo que elijas cambia el orden de",
  "  │ los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "  ❯ 1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya",
  "       no se usan, y las viejas quedan archivadas en un respaldo",
  "       comprimido por si alguien las necesita después; es lo más seguro",
  "       pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o",
  "       proceso, y las demás se borran después de un respaldo; tarda la",
  "       mitad pero hay que confirmar la lista antes de empezar.",
  "    3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el",
  "       anterior y los tableros siguen leyendo de ahí hasta que alguien",
  "       decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de",
  "       mantenimiento cuando el área de ventas confirme qué tableros",
  "       siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "    5. Type something else",
  " ↑ 5 more lines",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** la basica en 120x14: la lista recortada (120x14). */
export const CUT_BASIC = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Base",
  "",
  "  ¿Qué base de datos usamos para el módulo de reportes?",
  "  ❯ 1. PostgreSQL",
  "       La que ya usa el resto del sistema.",
  "    2. SQLite",
  "       Un archivo local, sin servidor.",
  "  ↓ 3. DuckDB",
  "       Columnar, rápida para análisis.",
  "  +1 more option",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** opcion multiple en 120x14 (120x14). */
export const CUT_MULTI = [
  "────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
  "  Ask · Revisión",
  "",
  "  ¿Qué partes reviso?",
  "  ❯ 1. [ ] Servidor",
  "           El código de Node.",
  "    2. [ ] Web",
  "           La interfaz en React.",
  "  ↓ 3. [ ] Android",
  "           La app del teléfono.",
  "       Submit",
  "  +1 more option",
  "  ↑/↓ to navigate · space to toggle · esc to cancel",
];

/** la larga en 120x14: recortada y corrida (120x14). */
export const CUT_LONG = [
  "  │ porque hay tablas que ya no se usan desde la versión 2 y otras que todavía alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el orden de los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "  ❯ 1. Migrar todo y archivar lo viejo",
  "       Se copian todas las tablas al esquema nuevo, incluidas las que ya no se usan, y las viejas quedan archivadas en",
  "       un respaldo comprimido por si alguien las necesita después; es lo más seguro pero también lo más lento.",
  "    2. Migrar solo lo que se usa",
  "       Se copian únicamente las tablas que hoy alimentan algún tablero o proceso, y las demás se borran después de un",
  "       respaldo; tarda la mitad pero hay que confirmar la lista antes de empezar.",
  "  ↓ 3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el anterior y los tableros siguen leyendo de ahí",
  "       hasta que alguien decida otra cosa.",
  " ↑ 4 more lines · +2 more options",
  "  ↑/↓ to navigate · enter to select · esc to cancel",
];

/** y con la marca en la respuesta propia (120x14). */
export const CUT_LONG_OWN = [
  "",
  "  │ Antes de seguir con la migración necesito saber cómo quieres manejar los datos viejos del módulo de reportes,",
  "  │ porque hay tablas que ya no se usan desde la versión 2 y otras que todavía alimentan los tableros del área de",
  "  │ ventas; según lo que elijas cambia el orden de los pasos y cuánto tiempo va a estar el sistema en mantenimiento",
  "  │ esta noche.",
  "  ↑ 3. Dejar los datos viejos donde están",
  "       No se toca nada de lo viejo: el esquema nuevo convive con el anterior y los tableros siguen leyendo de ahí",
  "       hasta que alguien decida otra cosa.",
  "    4. Posponer la migración",
  "       Se deja todo como está esta noche y se agenda otra ventana de mantenimiento cuando el área de ventas confirme",
  "       qué tableros siguen vivos y cuáles se pueden apagar sin avisar a nadie más.",
  "  ❯ 5. Type something else",
  " ↑ 2 more lines · +2 more options",
  "  ↑/↓ to navigate · enter to submit · ctrl+g to edit in Notepad · esc to cancel",
];

export const INPUTS = {
  "basica": {
    "questions": [
      {
        "question": "¿Qué base de datos usamos para el módulo de reportes?",
        "header": "Base",
        "multiSelect": false,
        "options": [
          {
            "label": "PostgreSQL",
            "description": "La que ya usa el resto del sistema."
          },
          {
            "label": "SQLite",
            "description": "Un archivo local, sin servidor."
          },
          {
            "label": "DuckDB",
            "description": "Columnar, rápida para análisis."
          }
        ]
      }
    ]
  },
  "larga": {
    "questions": [
      {
        "question": "Antes de seguir con la migración necesito saber cómo quieres manejar los datos viejos del módulo de reportes, porque hay tablas que ya no se usan desde la versión 2 y otras que todavía alimentan los tableros del área de ventas; según lo que elijas cambia el orden de los pasos y cuánto tiempo va a estar el sistema en mantenimiento esta noche.",
        "header": "Migración",
        "multiSelect": false,
        "options": [
          {
            "label": "Migrar todo y archivar lo viejo",
            "description": "Se copian todas las tablas al esquema nuevo, incluidas las que ya no se usan, y las viejas quedan archivadas en un respaldo comprimido por si alguien las necesita después; es lo más seguro pero también lo más lento."
          },
          {
            "label": "Migrar solo lo que se usa",
            "description": "Se copian únicamente las tablas que hoy alimentan algún tablero o proceso, y las demás se borran después de un respaldo; tarda la mitad pero hay que confirmar la lista antes de empezar."
          },
          {
            "label": "Dejar los datos viejos donde están",
            "description": "No se toca nada de lo viejo: el esquema nuevo convive con el anterior y los tableros siguen leyendo de ahí hasta que alguien decida otra cosa."
          },
          {
            "label": "Posponer la migración",
            "description": "Se deja todo como está esta noche y se agenda otra ventana de mantenimiento cuando el área de ventas confirme qué tableros siguen vivos y cuáles se pueden apagar sin avisar a nadie más."
          }
        ]
      }
    ]
  },
  "markdown": {
    "questions": [
      {
        "question": "¿Cuál de estos **pasos** hago primero con `pnpm`?",
        "header": "Primer paso",
        "multiSelect": false,
        "options": [
          {
            "label": "1. Instalar",
            "description": "2. Después, compilar con `pnpm build`."
          },
          {
            "label": "Compilar 2 veces",
            "description": "**Primero** typecheck, luego build."
          },
          {
            "label": "Nada",
            "description": "Esperar."
          }
        ]
      }
    ]
  },
  "renglon": {
    "questions": [
      {
        "question": "Encontré dos configuraciones distintas.\nLa del proyecto usa el puerto 3000 y la global el 8080. ¿Cuál dejo?",
        "header": "Puerto",
        "multiSelect": false,
        "options": [
          {
            "label": "3000",
            "description": ""
          },
          {
            "label": "8080",
            "description": ""
          }
        ]
      }
    ]
  },
  "cuatro": {
    "questions": [
      {
        "question": "¿Qué formato uso para la fecha?",
        "header": "Fecha",
        "multiSelect": false,
        "options": [
          {
            "label": "ISO",
            "description": "2026-10-23"
          },
          {
            "label": "Latina",
            "description": "23-10-2026"
          },
          {
            "label": "Larga",
            "description": "23 de octubre de 2026"
          },
          {
            "label": "Relativa",
            "description": "hace 2 días"
          }
        ]
      }
    ]
  },
  "multiple": {
    "questions": [
      {
        "question": "¿Qué partes reviso?",
        "header": "Revisión",
        "multiSelect": true,
        "options": [
          {
            "label": "Servidor",
            "description": "El código de Node."
          },
          {
            "label": "Web",
            "description": "La interfaz en React."
          },
          {
            "label": "Android",
            "description": "La app del teléfono."
          }
        ]
      }
    ]
  },
  "etiquetas": {
    "questions": [
      {
        "question": "¿Qué hago con la rama vieja?",
        "header": "Rama",
        "multiSelect": false,
        "options": [
          {
            "label": "Borrarla del remoto y también de la copia local",
            "description": "No queda nada."
          },
          {
            "label": "Archivarla con una etiqueta antes de borrarla",
            "description": "Se puede volver."
          }
        ]
      }
    ]
  },
  "multiple-etiquetas": {
    "questions": [
      {
        "question": "¿Qué hago con las ramas viejas?",
        "header": "Ramas",
        "multiSelect": true,
        "options": [
          {
            "label": "Borrarlas del remoto y también de la copia local",
            "description": "No queda nada."
          },
          {
            "label": "Archivarlas con una etiqueta antes de borrarlas",
            "description": "Se puede volver."
          }
        ]
      }
    ]
  },
  "dos-unicas": {
    "questions": [
      {
        "question": "¿Qué lenguaje usamos?",
        "header": "Lenguaje",
        "multiSelect": false,
        "options": [
          {
            "label": "TypeScript",
            "description": "Tipado estático."
          },
          {
            "label": "Python",
            "description": "Rápido de escribir."
          }
        ]
      },
      {
        "question": "¿Qué framework de pruebas?",
        "header": "Pruebas",
        "multiSelect": false,
        "options": [
          {
            "label": "Vitest",
            "description": "Rápido, compatible con Vite."
          },
          {
            "label": "Jest",
            "description": "El clásico."
          }
        ]
      }
    ]
  }
};
