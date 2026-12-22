/**
 * Icono de carpeta.
 *
 * SVG y no un emoji: los emoji de carpeta salen en color y con el tamano que
 * decide la fuente del sistema, que no es el mismo en Windows que en macOS.
 * Esto sigue a `currentColor` y encaja con el resto de los simbolos del panel.
 */
export function FolderIcon(): JSX.Element {
  return (
    <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">
      <path
        d="M1.5 3.5h4l1.2 1.6h7.8v7.4a1 1 0 0 1-1 1h-12a1 1 0 0 1-1-1V3.5z"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
    </svg>
  );
}
