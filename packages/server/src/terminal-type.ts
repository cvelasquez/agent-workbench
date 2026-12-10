/**
 * Que terminal es la de la pagina, para todo lo que corre en una pty
 * (09-12-2026, §2.1).
 *
 * La terminal de la pagina es xterm.js, y entiende lo mismo que un
 * `xterm-256color`: eso se le declara con `TERM` a cada proceso que la app lanza
 * en una pty. node-pty ya lo hace en macOS y Linux a partir de `name`; en Windows
 * calcula el nombre y no lo pone en el entorno, asi que la CLI heredaba el `TERM`
 * del servidor: ninguno si la app se abrio fuera de Windows Terminal (con doble
 * clic en `Agent Workbench.cmd`, por ejemplo).
 *
 * Sin el, Claude Code dibuja con sus simbolos de respaldo: su caja empieza con
 * `>` y no con `❯`, y ningun lector de su pantalla la encuentra (el dictado, la
 * cola, el borrador apartado, las sugerencias, la pregunta y el rewind). Medido
 * con la 2.1.337: sin `TERM` ni `WT_SESSION`, `>`; con cualquiera de los dos, `❯`.
 *
 * Es la unica variable que gana lo que se lanza en una pty, y no es de ninguna
 * cuenta: la excepcion esta escrita en §2.1. Un adaptador sigue sin poder agregar
 * nada.
 */

/** El tipo de terminal que se declara: el `name` de node-pty y el `TERM` del entorno. */
export const TERMINAL_TYPE = 'xterm-256color';

/**
 * El entorno de un proceso en una pty: el mismo, con `TERM` declarado. Uno
 * heredado se reemplaza, como hace node-pty en macOS y Linux. No toca el que
 * recibe.
 */
export function withTerminalType(env: Readonly<Record<string, string>>): Record<string, string> {
  return { ...env, TERM: TERMINAL_TYPE };
}
