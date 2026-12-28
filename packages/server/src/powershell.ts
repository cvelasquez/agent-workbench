/**
 * El Windows PowerShell que trae el sistema, para lo que Windows sabe y Node no
 * puede preguntar sin un modulo nativo: quien tiene abierta una carpeta
 * (`worktrees/holders.ts`, §6.38) y cuando nacio un proceso (`process-owner.ts`,
 * §4.13).
 */

import { spawn, type ChildProcessByStdio } from 'node:child_process';
import path from 'node:path';
import type { Readable, Writable } from 'node:stream';

export interface PowerShellLimits {
  /** Hasta cuando se lo espera, con su arranque: unos 200 ms (medido). */
  timeoutMs: number;
  /** Lo mas que se le lee. Si dice mas, no se le cree nada. */
  maxChars: number;
}

/** Se arma desde `SystemRoot`: Windows puede estar en otra unidad. */
function powershellPath(): string {
  const systemRoot = process.env['SystemRoot'] ?? process.env['windir'] ?? 'C:\\Windows';
  return path.win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

/**
 * La salida de PowerShell con el guion por la entrada, o null si no arranco, se
 * paso de tiempo o hablo de mas. El guion va solo en ASCII, y termina con una
 * linea en blanco: con `-Command -` la ultima corre recien ahi.
 */
export function runPowerShell(script: string, limits: PowerShellLimits): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ChildProcessByStdio<Writable, Readable, null>;
    try {
      child = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', '-'], {
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch {
      // Prohibido por una politica de la PC: Node lo lanza en el acto, no por `error`.
      resolve(null);
      return;
    }
    let output = '';
    let settled = false;
    const finish = (value: string | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => {
      child.kill();
      finish(null);
    }, limits.timeoutMs);
    timer.unref();
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      output += chunk;
      if (output.length <= limits.maxChars) return;
      child.kill();
      finish(null);
    });
    child.on('error', () => finish(null));
    child.on('close', () => finish(output));
    // Si PowerShell no arranco, escribirle falla: lo dice `error`.
    child.stdin.on('error', () => undefined);
    child.stdin.end(script);
  });
}
