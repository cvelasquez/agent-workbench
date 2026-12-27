/**
 * La copia que una rama tiene en un servidor, en los dos diálogos que la borran
 * de esta PC: quitarla y "Borrar la rama" (26-12-2026, §6.38). La app no se
 * conecta a ninguno (§2.4), así que la copia se queda, y lo que se ofrece es
 * dejarle al agente el pedido de borrarla. Si la base todavía no se subió, lo
 * dice: esa copia es lo único que hay allá de ese trabajo.
 */

import type { WorktreeRemoteCopy } from '@agent-workbench/shared';
import { t } from './i18n/index.js';

interface WorktreeRemoteCopyCheckProps {
  copy: WorktreeRemoteCopy;
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled: boolean;
}

export function WorktreeRemoteCopyCheck({ copy, checked, onChange, disabled }: WorktreeRemoteCopyCheckProps): JSX.Element {
  return (
    <label className="worktree-check">
      <input type="checkbox" checked={checked} onChange={(event) => onChange(event.target.checked)} disabled={disabled} />
      <span>
        {t('worktree.remoteCopy.ask', { host: copy.host, copy: copy.name })}
        <span className="modal-hint"> {t('worktree.askHint')}</span>
        {copy.basePushed === false && (
          <span className="modal-hint"> {t('worktree.remoteCopy.notPushed', { host: copy.host, base: copy.base })}</span>
        )}
      </span>
    </label>
  );
}
