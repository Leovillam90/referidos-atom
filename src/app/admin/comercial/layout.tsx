/**
 * El embudo y su ficha lateral: al tocar una tarjeta, /admin/comercial/ficha/[id]
 * se abre en el espacio «ficha» (ruta interceptada) sin salir del tablero.
 * Si se entra directo a ese enlace, se ve la ficha como página completa.
 */
export default function LayoutComercial({ children, ficha }: { children: React.ReactNode; ficha: React.ReactNode }) {
  return (
    <>
      {children}
      {ficha}
    </>
  );
}
