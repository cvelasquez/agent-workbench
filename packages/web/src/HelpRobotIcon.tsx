/**
 * El robot de la app (el de `public/favicon.svg`) en la fila del proyecto de
 * ayuda, en lugar del cuadrito de color (§6.41, 13-12-2026). Es el mismo
 * dibujo, pensado para 16 px; los colores salen del tema (`.help-robot-*` en
 * `styles.css`): el fondo es el verde de los botones, el mismo de sus pestanas
 * (`projectColor`).
 */
export function HelpRobotIcon(): JSX.Element {
  return (
    <svg className="help-robot" viewBox="0 0 32 32" aria-hidden="true">
      <rect className="help-robot-back" width="32" height="32" rx="7" />
      <g className="help-robot-head">
        {/* antena, cabeza y orejas */}
        <rect x="15" y="4" width="2" height="4" rx="1" />
        <circle cx="16" cy="4" r="2.2" />
        <rect x="6" y="8" width="20" height="16" rx="5" />
        <rect x="3" y="13" width="2.5" height="6" rx="1.25" />
        <rect x="26.5" y="13" width="2.5" height="6" rx="1.25" />
      </g>
      <g className="help-robot-face">
        {/* ojos y boca */}
        <circle cx="12" cy="15" r="2.4" />
        <circle cx="20" cy="15" r="2.4" />
        <rect x="11" y="19.5" width="10" height="2" rx="1" />
      </g>
    </svg>
  );
}
