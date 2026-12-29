/**
 * El modo de permiso, a la izquierda de la barra del cuadro de escritura.
 *
 * Va del otro lado que el modelo y el esfuerzo, y no es un capricho de
 * simetria: es lo que decide **cuanto puede hacer el agente sin preguntar**, y
 * eso se mira antes de escribir el mensaje, no despues. Modelo y esfuerzo se
 * eligen una vez y se olvidan; el modo se cambia a mitad de una tarea —"pasá a
 * plan y proponeme algo antes de tocar nada"— y por eso queda donde empieza la
 * lectura.
 *
 * Sigue la misma regla que los otros dos (§5.4): **muestra lo observado, no lo
 * pedido.** Sale de las lineas `permission-mode` del archivo de sesion, asi que
 * si el usuario cicla con `shift+tab` en la solapa CLI el combo se entera por
 * el mismo camino.
 *
 * Lo que lo diferencia, y esta en el titulo del combo: la CLI **no tiene** un
 * comando para esto, solo `shift+tab`, que cicla. Cambiarlo desde aca son N
 * pulsaciones contadas por el servidor. Si alguien ciclo en la terminal y la
 * CLI todavia no escribio la linea que lo dice, la cuenta apunta a otro lado —
 * se ve en la solapa CLI, y el combo se corrige solo en cuanto el archivo
 * hable. Con la CLI cuyo ciclo cambia (Antigravity) no se cuentan: el servidor
 * mira la pantalla despues de cada una (§5.4.2).
 */

import { useEffect, useState } from 'react';
import {
  isPermissionMode,
  type PermissionCycleCapability,
  type PermissionMode,
} from '@agent-workbench/shared';
import { modeChangeBlocked, modeControlTitle, modeLabel, shownMode } from './agent-ui.js';
import { t } from './i18n/index.js';

interface ModeControlProps {
  /** Modo observado en el archivo, o null si todavia no lo dijo. */
  mode: PermissionMode | null;
  /**
   * El ciclo que declara la CLI de la pestana: los modos, en el orden en que
   * los recorre la tecla, y con cual se lanza. Es el mismo que usa el servidor
   * para contar pulsaciones (lo compara `check-agent-registry.mjs`).
   */
  cycle: PermissionCycleCapability;
  disabled: boolean;
  /** true en una pestana de solo lectura (revision o ayuda): no ofrece `bypassPermissions`. */
  readOnly?: boolean;
  /**
   * Lo que la CLI esta esperando, segun su estado, o null. Con una CLI cuya
   * tecla de ciclo aprueba lo pendiente (hito 27) el combo se apaga mientras
   * espera: cambiar el modo ahi aprobaria algo que nadie leyo.
   */
  waitingFor?: string | null;
  onChange: (mode: PermissionMode) => void;
}

export function ModeControl({
  mode,
  cycle,
  disabled,
  readOnly = false,
  waitingFor = null,
  onChange,
}: ModeControlProps): JSX.Element {
  /*
    Sin observacion vale con que se lanzo la pestana, que lo pone la propia
    aplicacion (`--permission-mode auto`). No es una suposicion: es un
    argumento de la linea de comandos que escribimos nosotros. Por eso este
    combo no tiene un estado "sin datos" como el de modelo — ahi el dato es de
    la CLI y puede no existir, aca es nuestro.
  */
  const current = shownMode(mode, cycle);
  const showBypass = cycle.bypassOption === true && !readOnly;
  const isBypass = current === 'bypassPermissions';
  const [pendingRelaunch, setPendingRelaunch] = useState<PermissionMode | null>(null);

  useEffect(() => {
    if (pendingRelaunch === null) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setPendingRelaunch(null);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [pendingRelaunch]);

  const handleSelect = (next: PermissionMode): void => {
    if (next === current) return;
    if (next === 'bypassPermissions' || isBypass) {
      setPendingRelaunch(next);
      return;
    }
    onChange(next);
  };

  return (
    <>
      <select
        className={`agent-select agent-select-mode${isBypass ? ' agent-select-mode-danger' : ''}`}
        value={current}
        disabled={disabled || modeChangeBlocked(cycle, waitingFor)}
        onChange={(event) => {
          if (isPermissionMode(event.target.value)) handleSelect(event.target.value);
        }}
        title={modeControlTitle(current, cycle, waitingFor)}
      >
        {cycle.modes.map((entry) => (
          <option key={entry} value={entry}>
            {modeLabel(entry)}
          </option>
        ))}
        {showBypass && (
          <option value="bypassPermissions" className="agent-select-danger">
            {modeLabel('bypassPermissions')}
          </option>
        )}
      </select>
      {pendingRelaunch !== null && (() => {
        const enteringBypass = pendingRelaunch === 'bypassPermissions';
        const dialogTitle = enteringBypass ? t('mode.bypassConfirm.title') : t('mode.bypassLeave.title');
        return (
          <div className="modal-backdrop" onClick={() => setPendingRelaunch(null)}>
            <div
              className="modal worktree-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={dialogTitle}
              onClick={(event) => event.stopPropagation()}
            >
              <header className="modal-header">
                <span className="modal-title">{dialogTitle}</span>
                <button
                  type="button"
                  className="icon-button"
                  onClick={() => setPendingRelaunch(null)}
                  title={t('common.close')}
                >
                  ×
                </button>
              </header>
              <div className="modal-body">
                <p className={enteringBypass ? 'worktree-warning' : 'modal-hint'}>
                  {enteringBypass
                    ? t('mode.bypassConfirm.body')
                    : t('mode.bypassLeave.body', { mode: modeLabel(pendingRelaunch) })}
                </p>
                <div className="worktree-actions close-tab-actions">
                  <button type="button" className="link-button" onClick={() => setPendingRelaunch(null)}>
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className={enteringBypass ? 'primary-button primary-button-danger' : 'primary-button'}
                    onClick={() => {
                      const chosen = pendingRelaunch;
                      setPendingRelaunch(null);
                      onChange(chosen);
                    }}
                  >
                    {enteringBypass ? t('mode.bypassConfirm.confirm') : t('mode.bypassLeave.confirm')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}
    </>
  );
}
