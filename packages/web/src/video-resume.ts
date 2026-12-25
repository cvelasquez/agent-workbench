/**
 * Seguir un video por donde iba cuando su direccion vence a la mitad (§6.33.1,
 * 25-12-2026): que hacer con cada aviso del reproductor del navegador. Sin DOM,
 * para poder probarlo.
 *
 * **La pausa de despues de un error no es del usuario** (medido en Chrome y Edge
 * 159): el navegador avisa el error, y a los 2 ms pausa el video por su cuenta.
 * Tomada por una del usuario, el video quedaba detenido con la direccion nueva
 * ya cargada.
 */

export class VideoResume {
  /** Si tiene que andar: arranca solo, y despues es lo que haga el usuario. */
  private running = true;
  /** Donde quedo el que fallo. null mientras no falle. */
  private at: { time: number; rate: number } | null = null;

  played(): void {
    this.running = true;
  }

  /** Se pauso. false si lo hizo el navegador, por el error: va a seguir. */
  paused(): boolean {
    if (this.at !== null) return false;
    this.running = false;
    return true;
  }

  /** Fallo, y viene otra direccion. Si esa tambien falla, vale donde iba la primera vez. */
  failed(time: number, rate: number): void {
    this.at ??= { time, rate };
  }

  /** Cargo su principio: por donde seguir, o null si es la primera direccion. */
  loaded(): { time: number; rate: number; running: boolean } | null {
    const at = this.at;
    this.at = null;
    return at === null ? null : { ...at, running: this.running };
  }
}
