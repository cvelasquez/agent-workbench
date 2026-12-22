/**
 * La sugerencia de apoyar el proyecto (§6.28): un cartel entre los de arriba,
 * una vez por versión, que se va solo a los 30 s o con "Ahora no".
 *
 * Pide la estrella en GitHub, y al lado la donación. Quien ya abrió GitHub desde
 * acá ve sólo la donación, como antes de la estrella.
 *
 * Que ya se mostró se anota al dibujarlo, no al cerrarlo: una recarga no lo
 * trae de vuelta. El enlace abre en otra pestaña; dentro de la app del
 * teléfono, el visor manda lo de afuera al navegador (§15.5).
 */

import { useEffect, useState } from 'react';
import { t } from './i18n/index.js';
import {
  APP_VERSION,
  REPO_URL,
  STAR_OPENED_STORAGE_KEY,
  SUPPORT_NOTICE_HIDE_MS,
  SUPPORT_NOTICE_STORAGE_KEY,
  SUPPORT_URL,
  parseStoredStarOpened,
  parseStoredSupportNotice,
  shouldShowSupportNotice,
} from './support.js';
import { readStored, writeStored } from './window-prefs.js';

/** El enlace para dejar la estrella, el mismo en el cartel y en el diálogo de atajos. */
export function StarLink({ className, onOpen }: { className?: string; onOpen?: () => void }): JSX.Element {
  return (
    <a
      className={className}
      href={REPO_URL}
      target="_blank"
      rel="noreferrer noopener"
      onClick={() => {
        writeStored(STAR_OPENED_STORAGE_KEY, 'true');
        onOpen?.();
      }}
    >
      {t('support.starLink')}
    </a>
  );
}

export function SupportNotice(): JSX.Element | null {
  const [visible, setVisible] = useState(() =>
    shouldShowSupportNotice(
      readStored<string | null>(SUPPORT_NOTICE_STORAGE_KEY, null, parseStoredSupportNotice),
      APP_VERSION,
    ),
  );
  // Se lee una vez, al dibujarlo: abrir GitHub desde el diálogo no le cambia el texto a la vista.
  const [starOpened] = useState(() => readStored(STAR_OPENED_STORAGE_KEY, false, parseStoredStarOpened));

  useEffect(() => {
    if (!visible) return;
    writeStored(SUPPORT_NOTICE_STORAGE_KEY, APP_VERSION);
    const timer = window.setTimeout(() => setVisible(false), SUPPORT_NOTICE_HIDE_MS);
    return () => window.clearTimeout(timer);
  }, [visible]);

  if (!visible) return null;
  const close = (): void => setVisible(false);
  return (
    <div className="banner banner-support" role="status">
      <span>{starOpened ? t('support.notice') : t('support.starNotice')}</span>
      {!starOpened && (
        <span className="banner-support-action">
          <span aria-hidden="true">★</span> <StarLink className="banner-support-link" onOpen={close} />
        </span>
      )}
      <a
        className={starOpened ? 'banner-support-link' : 'banner-support-other'}
        href={SUPPORT_URL}
        target="_blank"
        rel="noreferrer noopener"
        onClick={close}
      >
        {t('support.link')}
      </a>
      <button className="link-button banner-support-dismiss" onClick={close}>
        {t('support.dismiss')}
      </button>
    </div>
  );
}
