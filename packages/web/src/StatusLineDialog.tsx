/**
 * Dialogo para configurar la status line opcional de una CLI (hito 27,
 * Antigravity CLI).
 *
 * Esa CLI no deja en disco nada que diga si trabaja, si espera un permiso ni
 * cuantos tokens lleva: lo publica solo por su status line, un comando que el
 * usuario configura en su `settings.json`. La app escribe el script en su propia
 * carpeta y **muestra** la linea; no escribe ese archivo, no manda
 * `/statusline` y no ofrece un boton que lo haga. Lo edita el usuario.
 *
 * Tres cosas que el dialogo dice sin que haya que preguntar:
 *
 *  - **Que se gana**: el estado de la pestana, la barra de "esperando" y el
 *    medidor con la ventana exacta. No promete "lista para recibir": con esta
 *    CLI una pestana nueva no tiene conversacion hasta el primer mensaje, y no
 *    hay a que esperar (mandar notas sigue apagado).
 *  - **Que guarda el script**: estado, modelo, tokens y cuanto queda de la
 *    cuota, en la carpeta de la app. Nunca el email, el plan ni el costo, que
 *    la CLI tambien le pasa.
 *  - **Que corre en toda sesion de la CLI**, tambien fuera de la app, y necesita
 *    `node` en el PATH de esa sesion.
 *
 * Desde el hito 47 sirve tambien para la status line de Claude Code, que solo
 * publica los limites del plan (`purpose: 'plan-limits'`): cambian lo que se
 * gana y lo que guarda el script, y se suma que la CLI admite una sola status
 * line y que con una propia deja de mostrar algunas ayudas de su pie.
 *
 * Desde el 27-10-2026 ofrece ademas copiar un pedido para que un agente de IA
 * pegue la linea por el usuario (`statusLineAgentPrompt`): la app sigue sin
 * escribir el archivo. Desde el 21-11-2026, ademas, "Pedirle a <CLI> que lo
 * configure" abre una pestana de esa CLI con ese pedido ya mandado: lo edita
 * el agente, no la app. Si la CLI no deja que su agente toque ese archivo, en
 * vez del boton se dice eso (`statusLineAskOffer`, 20-12-2026).
 *
 * "Comprobar" pide que el servidor relea la configuracion; igual se entera solo
 * en un par de segundos. `Escape` cierra sin llegar a la terminal, como el
 * dialogo de atajos: si no, interrumpiria a la CLI.
 */

import { useEffect, useRef, useState } from 'react';
import type { StatusLineSetupInfo } from '@agent-workbench/shared';
import { statusLineAgentPrompt, statusLineAskOffer, statusLineNoFragmentText, statusLineStateText } from './agent-ui.js';
import { t } from './i18n/index.js';
import { tRich } from './i18n/rich.js';

/** Cuanto dura el tilde de "copiado". Como el del arbol de archivos. */
const COPIED_MS = 1_000;
/** Si la respuesta a "Comprobar" no llega en este plazo, el boton vuelve igual. */
const CHECKING_MAX_MS = 5_000;

interface StatusLineDialogProps {
  info: StatusLineSetupInfo;
  /** El nombre de la CLI, para el titulo. */
  agentLabel: string;
  /**
   * Para que es la status line: `status`, la que publica el estado de la
   * pestana y los tokens (hito 27); `plan-limits`, la que solo publica los
   * limites del plan (hito 47). Ausente, `status`.
   */
  purpose?: 'status' | 'plan-limits';
  /**
   * Abre una pestana nueva de esa CLI con el pedido de pegar la linea
   * (`statusLineAgentPrompt`), y el servidor se lo manda cuando esta lista.
   * Ausente (sin carpeta donde abrirla), no se ofrece.
   */
  onAskAgent?: (prompt: string) => void;
  onRefresh: () => void;
  onClose: () => void;
}

export function StatusLineDialog({
  info,
  agentLabel,
  purpose = 'status',
  onAskAgent,
  onRefresh,
  onClose,
}: StatusLineDialogProps): JSX.Element {
  /** Cual de las dos copias muestra el tilde: la linea o el pedido para un agente. */
  const [copied, setCopied] = useState<'line' | 'prompt' | null>(null);
  const [checking, setChecking] = useState(false);
  const copiedTimer = useRef<number | null>(null);
  const checkingTimer = useRef<number | null>(null);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose]);

  /*
    La respuesta a "Comprobar" es una lista de CLIs nueva, y con ella un objeto
    `info` nuevo aunque diga lo mismo: es la senal de que ya se comprobo.
  */
  useEffect(() => {
    setChecking(false);
  }, [info]);

  useEffect(
    () => () => {
      if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
      if (checkingTimer.current !== null) window.clearTimeout(checkingTimer.current);
    },
    [],
  );

  const copy = (what: 'line' | 'prompt', text: string): void => {
    void navigator.clipboard
      .writeText(text)
      .then(() => {
        setCopied(what);
        if (copiedTimer.current !== null) window.clearTimeout(copiedTimer.current);
        copiedTimer.current = window.setTimeout(() => setCopied(null), COPIED_MS);
      })
      .catch(() => setCopied(null));
  };

  const check = (): void => {
    setChecking(true);
    onRefresh();
    if (checkingTimer.current !== null) window.clearTimeout(checkingTimer.current);
    checkingTimer.current = window.setTimeout(() => setChecking(false), CHECKING_MAX_MS);
  };

  const active = info.state === 'active';
  const title = t('statusLine.title', { agent: agentLabel });
  const planLimits = purpose === 'plan-limits';
  const agentPrompt = statusLineAgentPrompt(info, agentLabel);
  const ask = statusLineAskOffer(info, onAskAgent !== undefined);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <span className="modal-title">{title}</span>
          <button className="icon-button" onClick={onClose} title={t('common.close')}>
            ×
          </button>
        </header>

        <div className="modal-body">
          <p className={`status-line-state${active ? ' status-line-state-active' : ''}`}>
            {statusLineStateText(info.state)}
          </p>

          <p className="modal-hint">{planLimits ? t('statusLine.planBenefit') : t('statusLine.benefit')}</p>
          {planLimits && <p className="modal-hint">{t('statusLine.planReplaces')}</p>}

          {/*
            El camino corto (21-11-2026): que lo haga el agente. La app sigue
            sin escribir el archivo; lo edita la CLI, como cualquier pedido.
          */}
          {ask === 'ask' && agentPrompt !== null && (
            <div className="status-line-ask">
              <button className="primary-button" onClick={() => onAskAgent?.(agentPrompt)}>
                {t('statusLine.askAgent')}
              </button>
              <span className="modal-hint">{t('statusLine.askAgentHint', { agent: agentLabel })}</span>
            </div>
          )}
          {ask === 'blocked' && <p className="modal-hint">{t('statusLine.agentBlocked', { agent: agentLabel })}</p>}

          <h3 className="modal-section">{t('statusLine.lineSection')}</h3>
          {info.fragment === null ? (
            <p className="modal-hint">{planLimits ? t('statusLine.planNoFragment') : statusLineNoFragmentText()}</p>
          ) : (
            <>
              <p className="modal-hint">{tRich('statusLine.mergeHint')}</p>
              <div className="status-line-fragment">
                <pre className="tool-pre">{info.fragment}</pre>
                <button
                  className="link-button"
                  onClick={() => copy('line', info.fragment ?? '')}
                  title={t('statusLine.copyTitle')}
                >
                  {copied === 'line' ? <>✓ {t('statusLine.copied')}</> : t('statusLine.copy')}
                </button>
              </div>
              {agentPrompt !== null && (
                <p className="modal-hint">
                  <button
                    className="link-button"
                    onClick={() => copy('prompt', agentPrompt)}
                    title={t('statusLine.copyPromptTitle')}
                  >
                    {copied === 'prompt' ? <>✓ {t('statusLine.promptCopied')}</> : t('statusLine.copyPrompt')}
                  </button>
                </p>
              )}
            </>
          )}

          <h3 className="modal-section">{t('statusLine.whereSection')}</h3>
          <p className="status-line-path">{info.settingsPath}</p>
          <p className="modal-hint">{t('statusLine.whereHint')}</p>

          <h3 className="modal-section">{t('statusLine.scriptSection')}</h3>
          <p className="modal-hint">{planLimits ? t('statusLine.planScriptHint') : t('statusLine.scriptHint')}</p>
          <p className="status-line-path">{info.scriptPath}</p>
          <p className="modal-hint">{tRich('statusLine.runsEverywhere')}</p>

          <div className="status-line-actions">
            <button className="primary-button" onClick={check} disabled={checking}>
              {checking ? t('statusLine.checking') : t('statusLine.check')}
            </button>
            <span className="modal-hint">{t('statusLine.checkHint')}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
