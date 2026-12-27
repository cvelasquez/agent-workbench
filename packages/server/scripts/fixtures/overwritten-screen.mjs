// Una pantalla dibujada encima de otra, borrando con espacios (26-12-2026, §5.5.4).
//
// Una CLI puede borrar lo que habia en una fila de dos formas: con la secuencia de borrar, que deja las celdas
// vacias, o escribiendo espacios, que las deja escritas. Antigravity CLI hace lo segundo cuando la conversacion ya
// lleno la pantalla. A la vista es igual, pero el emulador conservaba esos espacios al final de cada fila, y una fila
// "vacia" ya no era ''. Las pantallas de `fixtures/` estan guardadas sin ellos: por eso esto las vuelve a dibujar.

/** Las filas que lee la app de `lines`, dibujadas de esa forma en una terminal de `cols` columnas. */
export async function overwrittenLines(createPtyScreen, lines, cols) {
  const at = (row) => `\x1b[${row + 1};1H`;
  const drawn = lines.map((line, row) => `${at(row)}${' '.repeat(cols)}${at(row)}${line}`).join('');
  const screen = createPtyScreen(cols, lines.length, drawn);
  try {
    return await screen.lines();
  } finally {
    screen.dispose();
  }
}
