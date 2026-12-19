/**
 * Una sesion = un proceso vivo dentro de su propia pty.
 *
 * Que proceso sea lo decide quien la construye: la CLI para una pestana, la
 * consola del sistema para el panel derecho. Aca abajo son lo mismo — un
 * ejecutable, unos argumentos y un tamano— y esa indiferencia es a proposito:
 * el manejo de ConPTY, el resize y el cierre no se escriben dos veces.
 *
 * El entorno tambien lo decide quien la construye, y llega ya armado: el de una
 * pestana y el de la consola salen de todos los adaptadores encadenados
 * (`AgentRegistry.composedEnvironment`, que aplica el `environment()` de cada
 * uno). Aca solo se le declara que terminal es (`TERM`, `terminal-type.ts`), la
 * excepcion escrita en §2.1. REGLA DURA que se cumple alla: el entorno se hereda
 * del proceso padre y **nunca gana variables** de un adaptador, mucho menos de
 * autenticacion.
 */

import { spawn, type IPty } from 'node-pty';
import type { WindowsKeys } from './agents/adapter.js';
import { TERMINAL_TYPE, withTerminalType } from './terminal-type.js';
import { WindowsKeyboard } from './windows-keys.js';

/** Cuanto esperamos a que el proceso ceda ante SIGTERM antes de matarlo. */
const GRACEFUL_KILL_TIMEOUT_MS = 3_000;

/**
 * Que lanzar, ya resuelto.
 *
 * Se pide resuelto y no como "el comando `claude`" porque quien lo resuelve
 * —`agents/locate.ts`, `shell-locator`— es tambien quien sabe si hace falta pasar
 * por `cmd.exe` (el caso del shim `.cmd`). Aca no se adivina nada.
 */
export interface LaunchSpec {
  file: string;
  args: readonly string[];
}

export interface PtySessionOptions {
  launch: LaunchSpec;
  /** Directorio de trabajo del proceso. */
  cwd: string;
  /**
   * Entorno completo del proceso, ya filtrado. Se usa tal cual, con `TERM`
   * declarado (`terminal-type.ts`): node-pty no hereda nada por su cuenta cuando
   * se le pasa uno.
   */
  env: Record<string, string>;
  cols: number;
  rows: number;
  /** Lo que la CLI recibe como teclas en Windows (`AgentInput.windowsKeys`). Ausente: todo como texto. */
  windowsKeys?: WindowsKeys | undefined;
  onData: (chunk: string) => void;
  onExit: (exitCode: number, signal: number | null) => void;
}

export class PtySession {
  private readonly pty: IPty;
  private readonly keyboard: WindowsKeyboard;
  private killTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  readonly cwd: string;
  /** Se cumple cuando el proceso termino, se lo pidiera o no. */
  readonly exited: Promise<void>;

  constructor(private readonly options: PtySessionOptions) {
    this.cwd = options.cwd;
    this.keyboard = new WindowsKeyboard(options.windowsKeys, process.platform);
    let markExited: () => void = () => undefined;
    this.exited = new Promise((resolve) => {
      markExited = resolve;
    });

    this.pty = spawn(
      options.launch.file,
      [...options.launch.args],
      {
        // `name` y `TERM` declaran que terminal es. En macOS y Linux node-pty pone
        // `TERM` a partir de `name`; en Windows no, y sin el Claude Code dibuja su
        // caja con `>` y no con `❯` (09-12-2026). No es una configuracion de
        // autenticacion.
        name: TERMINAL_TYPE,
        cols: options.cols,
        rows: options.rows,
        cwd: options.cwd,
        env: withTerminalType(options.env),
        // En Windows node-pty usa ConPTY por defecto desde Windows 10.
        useConpty: process.platform === 'win32' ? true : undefined,
      },
    );

    this.pty.onData((chunk) => {
      this.keyboard.watch(chunk);
      if (!this.disposed) this.options.onData(chunk);
    });

    this.pty.onExit(({ exitCode, signal }) => {
      this.clearKillTimer();
      this.disposed = true;
      markExited();
      this.options.onExit(exitCode, signal ?? null);
    });
  }

  get pid(): number {
    return this.pty.pid;
  }

  /**
   * Teclas del usuario y mensajes de la app, sin filtrar. Es el unico lugar que
   * escribe en la pty: lo que una CLI recibe como teclas en Windows se convierte
   * aca, venga del cuadro o de la solapa CLI (`windows-keys.ts`).
   */
  write(data: string): void {
    if (this.disposed) return;
    this.pty.write(this.keyboard.encode(data));
  }

  /**
   * Reenvia el tamano al pty. Sin esto la CLI redibuja sobre un ancho que no es
   * el real y la pantalla queda rota.
   */
  resize(cols: number, rows: number): void {
    if (this.disposed) return;
    try {
      this.pty.resize(cols, rows);
    } catch {
      // El pty puede haber muerto entre el chequeo y la llamada. No es fatal.
    }
  }

  /**
   * Cierre limpio: SIGTERM y, si no cede, SIGKILL. En Windows, ninguna de las
   * dos cosas.
   *
   * OJO, esto ya rompio una vez y no de forma obvia. En Windows node-pty
   * **lanza** si se le pasa una senal a `kill()`, y ademas difiere la llamada
   * hasta que el pty emite su primer dato. Con lo cual pasaba una de dos:
   *
   *  - pty todavia sin datos: el throw sale diferido, desde adentro de un
   *    callback del socket de node-pty. Ahi no llega ningun try/catch nuestro,
   *    queda como excepcion no capturada y **se cae el servidor entero** —
   *    todas las demas pestanas con el.
   *  - pty ya andando: el throw es sincronico, lo agarra el catch... y el
   *    proceso nunca se mata. La pestana desaparece de la UI y la CLI queda
   *    dando vueltas como proceso huerfano.
   *
   * Sin senal no hay ninguno de los dos casos: ConPTY termina el proceso de una
   * y no hay escalada que hacer.
   */
  dispose(): void {
    if (this.disposed) return;

    if (process.platform === 'win32') {
      try {
        this.pty.kill();
      } catch {
        // Ya se habia ido por su cuenta.
        this.disposed = true;
      }
      return;
    }

    try {
      this.pty.kill('SIGTERM');
    } catch {
      this.disposed = true;
      return;
    }

    this.killTimer = setTimeout(() => {
      if (this.disposed) return;
      try {
        this.pty.kill('SIGKILL');
      } catch {
        // Ya se fue por su cuenta.
      }
    }, GRACEFUL_KILL_TIMEOUT_MS);

    // No mantengas vivo el proceso de Node solo por este temporizador.
    this.killTimer.unref();
  }

  private clearKillTimer(): void {
    if (this.killTimer !== null) {
      clearTimeout(this.killTimer);
      this.killTimer = null;
    }
  }
}
