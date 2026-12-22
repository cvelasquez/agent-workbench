/**
 * Abre una ruta con la aplicacion que el sistema tenga asociada, o la muestra en
 * el explorador.
 *
 * **No se elige editor y no hay nada que configurar.** El sistema operativo ya
 * sabe con que abre el usuario un `.ts`; una opcion "ruta a mi editor" en la
 * app seria una preferencia mas que mantener para llegar al mismo resultado.
 *
 * La ruta llega siempre comprobada, y aca no se valida: `revealPath` la recibe
 * de `path-guard` (dentro del `cwd` de la pestana) o armada por el servidor (la
 * copia propia), y `showInFolder`, de `named-paths.ts` (§6.33.1). Es importante
 * que siga siendo asi: esto lanza un proceso.
 *
 * **Nada pasa por `cmd`** (§6.4, 21-12-2026). Hasta ese dia `revealPath` lanzaba
 * `cmd /c start "" <ruta>`, y Node solo pone comillas a un argumento con
 * espacios: una ruta sin espacios con un `&` (`D:\proyecto\a&calc`) ejecutaba lo
 * que seguia, y entre comillas `cmd` igual expande un `%VAR%`. En Windows se
 * lanza el explorador directo, con la ruta entre comillas armadas aca, y en
 * macOS y Linux `open` y `xdg-open`: ningun interprete de comandos lee la ruta.
 */

import { spawn } from 'node:child_process';
import path from 'node:path';

/** Lo que se lanza para abrir o mostrar una ruta. */
export interface LaunchPlan {
  command: string;
  args: string[];
  /** La linea va tal cual (`windowsVerbatimArguments`): las comillas las puso esto. */
  verbatim: boolean;
}

function launch(plan: LaunchPlan): void {
  try {
    // `windowsHide` apagado: nada de esto abre una consola, y ocultar el
    // explorador podria ocultar su ventana.
    const child = spawn(plan.command, plan.args, {
      stdio: 'ignore',
      detached: true,
      windowsHide: false,
      windowsVerbatimArguments: plan.verbatim,
    });
    child.on('error', (error) => {
      console.warn("[files] couldn't open the path:", error.message);
    });
    child.unref();
  } catch (error) {
    console.warn("[files] couldn't open the path:", error);
  }
}

/**
 * El explorador de Windows con la ruta entre comillas, armadas aca: Node no sabe
 * armar `/select,"C:\a b\c,d.png"`, la forma que el explorador lee con espacios
 * y comas. Medido el 21-12-2026: `a&b`, `%OS%`, comas y la raiz `"C:\"` abren lo
 * que nombran. Por su ruta entera, nunca por el nombre suelto, que Node buscaria
 * tambien en la carpeta actual. null si la ruta trae una comilla, que Windows no
 * admite en un nombre.
 */
function explorerPlan(absolutePath: string, select: boolean, systemRoot: string | undefined): LaunchPlan | null {
  if (absolutePath.includes('"')) return null;
  const command = path.win32.join(systemRoot ?? 'C:\\Windows', 'explorer.exe');
  return { command, args: [select ? `/select,"${absolutePath}"` : `"${absolutePath}"`], verbatim: true };
}

/**
 * Como se abre una ruta con lo que el sistema tenga asociado: una carpeta, en el
 * explorador; un archivo, con su programa, como con un doble clic (un `.exe` o un
 * `.bat` se ejecuta, igual que con `start`). null si la ruta no se puede escribir
 * en la linea (una comilla en Windows, o un caracter nulo).
 */
export function revealCommand(
  absolutePath: string,
  platform: string = process.platform,
  systemRoot: string | undefined = process.env['SystemRoot'],
): LaunchPlan | null {
  if (absolutePath.includes('\0')) return null;
  switch (platform) {
    case 'win32':
      return explorerPlan(absolutePath, false, systemRoot);
    case 'darwin':
      return { command: 'open', args: [absolutePath], verbatim: false };
    default:
      return { command: 'xdg-open', args: [absolutePath], verbatim: false };
  }
}

/** Abre una ruta con lo que el sistema tenga asociado (`revealCommand`). */
export function revealPath(absolutePath: string): void {
  const plan = revealCommand(absolutePath);
  if (plan !== null) launch(plan);
}

/**
 * Como se lanza el explorador para mostrar una ruta: una carpeta, abierta; un
 * archivo, elegido dentro de la suya. null si la ruta no se puede escribir en
 * la linea (una comilla en Windows, o un caracter nulo).
 */
export function showInFolderCommand(
  absolutePath: string,
  isDirectory: boolean,
  platform: string = process.platform,
  systemRoot: string | undefined = process.env['SystemRoot'],
): LaunchPlan | null {
  if (absolutePath.includes('\0')) return null;
  switch (platform) {
    case 'win32':
      return explorerPlan(absolutePath, !isDirectory, systemRoot);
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
 */
export function showInFolder(absolutePath: string, isDirectory: boolean): void {
  const plan = showInFolderCommand(absolutePath, isDirectory);
  if (plan !== null) launch(plan);
}
