import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export const metadata: Metadata = { title: "Política de tratamiento de datos · Referidos ATOM" };

/*
 * IMPORTANTE: este texto es una base. Antes de publicar, complétalo con los
 * datos reales de la empresa (razón social, NIT, dirección, correo de
 * contacto) y haz que lo revise quien lleve los temas legales.
 * Si cambias el texto, cambia también POLITICA_DATOS_VERSION en .env.local
 * y en Vercel, para saber qué versión aceptó cada referido.
 */
const RESPONSABLE = {
  nombre: "ATOM",
  correo: "[correo de contacto para datos personales]",
};

export default function PaginaPolitica() {
  const version = process.env.POLITICA_DATOS_VERSION ?? "—";

  return (
    <Card className="w-full max-w-2xl">
      <CardHeader>
        <CardTitle className="text-2xl font-black">Política de tratamiento de datos personales</CardTitle>
        <CardDescription>Programa de referidos ATOM · Versión {version}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 text-sm leading-relaxed text-muted-foreground [&_h2]:font-bold [&_h2]:text-foreground">
        <section className="grid gap-1">
          <h2>1. Responsable</h2>
          <p>
            {RESPONSABLE.nombre} es responsable del tratamiento de los datos personales recogidos en este
            formulario, de acuerdo con la Ley 1581 de 2012 y el Decreto 1074 de 2015.
          </p>
        </section>
        <section className="grid gap-1">
          <h2>2. Datos que recogemos</h2>
          <p>
            Si eres referido: nombre, correo electrónico, teléfono, cuenta de Dropi, si eres proveedor o marca y
            el plan que te interesa.
          </p>
          <p>Si eres referente: nombre, correo electrónico, teléfono y cuenta de Dropi.</p>
        </section>
        <section className="grid gap-1">
          <h2>3. Para qué los usamos</h2>
          <p>Si eres referido, usamos tus datos para:</p>
          <ul className="list-disc pl-5">
            <li>Gestionar el programa de referidos.</li>
            <li>
              Contactarte por llamada telefónica, WhatsApp y correo electrónico para presentarte los servicios de
              ATOM, acompañar la activación de tu cuenta y capacitarte.
            </li>
            <li>Verificar si te afiliaste a ATOM y con qué plan.</li>
            <li>Calcular y pagar el bono a la persona que te refirió.</li>
          </ul>
          <p>
            La persona que te refirió solo ve tu nombre de forma parcial (por ejemplo, «Ana M.») y el estado de tu
            proceso en el programa (si te registraste, el plan que te interesa o que tomaste y si te activaste en
            ATOM). No ve tu correo, tu celular ni tu cuenta de Dropi. También le avisaremos por correo que te
            registraste, con tu nombre de forma parcial.
          </p>
          <p>
            Puedes pedir en cualquier momento que no te contactemos más por llamada o WhatsApp escribiéndonos al
            correo de la sección 5 o diciéndolo a la persona de ATOM que te contacte.
          </p>
          <p>Si eres referente, usamos tus datos para:</p>
          <ul className="list-disc pl-5">
            <li>Crear tu cuenta, darte acceso a tu panel y tu link personal.</li>
            <li>Asociar a tus referidos, calcular tus bonos, pagarlos y enviarte los soportes de pago.</li>
            <li>Avisarte por correo sobre tus referidos y tus pagos.</li>
          </ul>
        </section>
        <section className="grid gap-1">
          <h2>4. Tus derechos</h2>
          <p>
            Puedes conocer, actualizar y corregir tus datos, pedir prueba de esta autorización,
            revocarla o pedir que borremos tus datos cuando no exista un deber legal de conservarlos,
            y presentar quejas ante la Superintendencia de Industria y Comercio.
          </p>
        </section>
        <section className="grid gap-1">
          <h2>5. Cómo ejercerlos</h2>
          <p>Escríbenos a {RESPONSABLE.correo}. Responderemos en los plazos que fija la ley.</p>
        </section>
        <section className="grid gap-1">
          <h2>6. Registro de tu autorización</h2>
          <p>
            Al enviar el formulario guardamos la fecha y la versión de esta política como prueba de que
            nos diste tu autorización. En el formulario de referidos guardamos además tu dirección IP y el
            navegador que usaste.
          </p>
        </section>
      </CardContent>
    </Card>
  );
}
