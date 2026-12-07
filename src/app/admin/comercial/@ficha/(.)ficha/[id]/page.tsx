import { Suspense } from "react";
import { CajonFicha } from "../../../cajon";
import { CargandoFicha, FichaContenido } from "../../../ficha";

/** La ficha lateral sobre el embudo (navegación desde una tarjeta). */
export default function FichaLateral({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={null}>
      <CajonFicha>
        <Suspense fallback={<CargandoFicha />}>
          {params.then(({ id }) => (
            <FichaContenido id={id} />
          ))}
        </Suspense>
      </CajonFicha>
    </Suspense>
  );
}
