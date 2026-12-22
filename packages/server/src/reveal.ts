/**
 * Abre una ruta con la aplicacion que el sistema tenga asociada.
 *
 * **No se elige editor y no hay nada que configurar.** El sistema operativo ya
 * sabe con que abre el usuario un `.ts`; una opcion "ruta a mi editor" en la
 * app seria una preferencia mas que mantener para llegar al mismo resultado.
 *
 * La ruta llega siempre resuelta por `path-guard`: aca no se valida nada
 * porque para este punto ya se comprobo que esta dentro del `cwd` de la
 * pestana. Es importante que siga siendo asi — esto lanza un proceso.
 *
 * Se usa `spawn` con la ruta como argumento aparte, nunca una linea de comando
 * armada por concatenacion. **Ojo con `revealPath` en Windows**: pasa por
 * `cmd /c start`, y Node solo pone comillas a un argumento con espacios, asi que
 * una ruta sin espacios con un `&` (`D:\proyecto\a&calc`) ejecuta lo que sigue
 * (medido con `echo` el 21-12-2026; pendiente en `CHECKLIST.md`). `showInFolder`
 * no pasa por `cmd`.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';

interface LaunchOptions {
  windowsHide: boolean;
  windowsVerbatimArguments: boolean;
}

function launch(command: string, args: string[], options: LaunchOptions): void {
  try {
    const child = spawn(command, args, { stdio: 'ignore', detached: true, ...options });
    child.on('error', (error) => {
      console.warn("[files] couldn't open the path:", error.message);
    });
    child.unref();
  } catch (error) {
    console.warn("[files] couldn't open the path:", error);
  }
}

export function revealPath(absolutePath: string): void {
  const [command, args] = ((): [string, string[]] => {
    switch (process.platform) {
      case 'win32':
        // El "" vacio es el titulo de la ventana. Sin el, `start` toma la ruta
        // entrecomillada como titulo y no abre nada.
        return [process.env['ComSpec'] ?? 'cmd.exe', ['/c', 'start', '', absolutePath]];
      case 'darwin':
        return ['open', [absolutePath]];
      default:
        return ['xdg-open', [absolutePath]];
    }
  })();
  launch(command, args, { windowsHide: true, windowsVerbatimArguments: false });
}

/**
 * Como se lanza el explorador para mostrar una ruta: una carpeta, abierta; un
 * archivo, elegido dentro de la suya. null si la ruta no se puede escribir en
 * la linea del explorador de Windows (una comilla, que Windows no admite en un
 * nombre, o un caracter nulo).
 */
export function showInFolderCommand(
  absolutePath: string,
  isDirectory: boolean,
  platform: string = process.platform,
  systemRoot: string | undefined = process.env['SystemRoot'],
): { command: string; args: string[]; verbatim: boolean } | null {
  if (absolutePath.includes('\0')) return null;
  switch (platform) {
    case 'win32': {
      if (absolutePath.includes('"')) return null;
      const command = path.win32.join(systemRoot ?? 'C:\\Windows', 'explorer.exe');
      // Las comillas las pone esto: `/select,"C:\a b\c,d.png"` es la forma que
      // el explorador lee con espacios y comas, y Node no sabe armarla.
      return { command, args: [isDirectory ? `"${absolutePath}"` : `/select,"${absolutePath}"`], verbatim: true };
    }
    case 'darwin':
      return { command: 'open', args: isDirectory ? [absolutePath] : ['-R', absolutePath], verbatim: false };
    default:
      // xdg-open no sabe elegir un archivo dentro de su carpeta: abre la carpeta.
      return { command: 'xdg-open', args: [isDirectory ? absolutePath : path.posix.dirname(absolutePath)], verbatim: false };
  }
}

/**
 * Muestra en el explorador del sistema algo que nombro el agente (§6.33.1): una
 * carpeta, abierta; un archivo, elegido dentro de la suya. **Nunca abre ni
 * ejecuta el archivo**: un `.exe` o un `.bat` que nombre el agente queda
 * seleccionado, y abrirlo es decision del usuario.
 *
 * A diferencia de `revealPath`, no pasa por `cmd`: se lanza el explorador
 * directo. `cmd /c` lee un `&` de la ruta como otro comando cuando la ruta no
 * tiene espacios, aunque vaya como argumento aparte (medido el 21-12-2026), y
 * una ruta de afuera del proyecto la pudo escribir cualquiera.
 */
export function showInFolder(absolutePath: string, isDirectory: boolean): void {
  const plan = showInFolderCommand(absolutePath, isDirectory);
  if (plan === null) return;
  // Sin `windowsHide`: el explorador no abre consola, y ocultarlo podria ocultar su ventana.
  launch(plan.command, plan.args, { windowsHide: false, windowsVerbatimArguments: plan.verbatim });
}
