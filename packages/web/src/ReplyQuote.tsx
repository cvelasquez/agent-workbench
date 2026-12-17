/**
 * El recuadro de un mensaje citado ("Responder", hito 67, §6.42): una barra de
 * color a la izquierda, quien lo dijo y sus primeras lineas. Es el mismo en el
 * cuadro, encima de lo que se escribe, y en el hilo, encima de lo que se
 * contesto.
 *
 * En el cuadro lleva una × para quitarlo. En el hilo su cabecera es un boton:
 * va al mensaje original y, si no esta cargado, despliega la cita ahi mismo.
 */

import { useState } from 'react';
import { t } from './i18n/index.js';
import { Markdown } from './Markdown.js';
import { quotePreview } from './reply-quote.js';

/** La cita puesta en el cuadro. No es un boton: el original esta en el hilo, justo arriba. */
export function ComposerQuote({ who, quote, onRemove }: { who: string; quote: string; onRemove: () => void }): JSX.Element {
  return (
    <div className="reply-quote composer-quote" role="group" aria-label={t('composer.quote.label', { label: who })}>
      <div className="reply-quote-head">
        <span className="reply-quote-who">{who}</span>
        <span className="reply-quote-text">{quotePreview(quote)}</span>
      </div>
      <button className="icon-button" onClick={onRemove} title={t('composer.quote.remove')} aria-label={t('composer.quote.remove')}>
        ×
      </button>
    </div>
  );
}

/**
 * La cita de un mensaje propio del hilo.
 *
 * `onOpen` lleva al original y devuelve false si no esta cargado. Desplegada es
 * un `<div>` con la cabecera aparte, y no un boton entero: lo citado puede
 * traer enlaces y bloques de codigo con sus propios botones.
 */
export function ThreadQuote({
  who,
  quote,
  complete,
  onOpen,
}: {
  who: string;
  quote: string;
  /** false si la cita llego recortada por el tope de transporte. */
  complete: boolean;
  onOpen: () => boolean;
}): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <div className={`reply-quote${open ? ' reply-quote-open' : ''}`}>
      <button
        className="reply-quote-head"
        onClick={() => setOpen(open ? false : !onOpen())}
        title={open ? t('thread.fold.less') : t('thread.quote.open')}
        aria-expanded={open}
      >
        <span className="reply-quote-who">{who}</span>
        {!open && <span className="reply-quote-text">{quotePreview(quote)}</span>}
      </button>
      {open && (
        <div className="reply-quote-body">
          <Markdown text={quote} />
          {!complete && <span className="part-truncated"> {t('thread.truncated')}</span>}
        </div>
      )}
    </div>
  );
}
