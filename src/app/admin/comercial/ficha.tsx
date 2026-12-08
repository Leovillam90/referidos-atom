import Link from "next/link";
import { z } from "zod";
import { BadgeDollarSign, CalendarPlus, Check, Lock, XCircle } from "lucide-react";
import { EstadoBonoEtiqueta } from "@/components/estado-bono";
import { buttonVariants } from "@/components/ui/button";
import { traerReferido, verificarSuperAdmin } from "@/lib/datos-admin";
import { formatoFecha, formatoFechaHoraIso, formatoPesos } from "@/lib/formato";
import { formatoTelefono } from "@/lib/telefono";
import { exigirAccesoComercial, nombreAsesor } from "@/lib/comercial/acceso";
import { cn } from "@/lib/utils";
import { LINK_AGENDA_CAPACITACION, LINK_VIDEOS_ACTIVACION } from "@/lib/config-programa";
import {
  COLUMNAS_EMBUDO,
  ESTADOS_CITA,
  RESULTADOS_NOTA,
  TIPOS_CITA,
  TIPOS_NOTA,
  esEtapa,
  grupoEtapa,
  textoPlazo,
  titulo,
  tituloEtapa,
  tituloMotivo,
  type Etapa,
} from "@/lib/comercial/etapas";
import { cuando, fechaCita, horaCita, momentoConsulta } from "@/lib/comercial/fechas";
import { enEtapaDesde } from "@/lib/comercial/filtros";
import { PLANTILLA_POR_ETAPA, primerNombre } from "@/lib/comercial/plantillas";
import {
  nombresEquipo,
  traerEquipo,
  traerFichaComercial,
  traerPlantillas,
  type EntradaHistorialComercial,
  type FichaCompleta,
} from "@/lib/comercial/datos";
import { Avatar, EtapaEtiqueta, SemaforoPlazo } from "./componentes";
import { FormularioDescartarPago } from "./formularios";
import { MenuSecundario, SiguientePaso, SugerenciaNoContesta, type DatosWhatsApp } from "./gestion";
import { PestanasFicha } from "./pestanas-ficha";

/**
 * Ficha del referido: barra de etapas, SIGUIENTE PASO, menú ⋯ y pestañas
 * (Actividad, Datos del referido, Tareas y citas). La usan la ficha lateral
 * sobre el embudo y la página completa (/admin/comercial/ficha/[id]).
 */
export async function FichaContenido({ id }: { id: string }) {
  const acceso = await exigirAccesoComercial();
  const { supabase, rol } = acceso;
  const esAdmin = rol === "super_admin";
  if (!z.uuid().safeParse(id).success) return <NoEncontrado />;

  // La base devuelve la ficha solo si le corresponde a quien consulta (el comercial: si está asignado a él)
  const [comercial, equipo, plantillas] = await Promise.all([
    traerFichaComercial(supabase, id),
    traerEquipo(supabase),
    traerPlantillas(supabase),
  ]);
  if (!comercial) return <NoEncontrado />;
  // Solo el super_admin: bono, cuenta Dropi y enlaces de administración
  const { datos } = esAdmin ? await verificarSuperAdmin() : { datos: null };
  const admin = datos ? await traerReferido(datos, id) : null;

  const { referido: r, ficha, citas, historial, etapa_automatica, pago_informado: pago } = comercial;
  const ahora = momentoConsulta();
  const nombres = nombresEquipo(equipo);
  const agendadas = citas.filter((c) => c.estado === "agendada").sort((a, b) => a.inicio.localeCompare(b.inicio));
  const proxima = agendadas[0] ?? null;
  const g = grupoEtapa(ficha.etapa);

  const whatsapp: DatosWhatsApp = {
    referidoId: r.id,
    etapa: ficha.etapa,
    telefono: r.telefono,
    plantillas,
    sugerida: PLANTILLA_POR_ETAPA[ficha.etapa],
    variables: {
      nombre: primerNombre(r.nombre),
      referente: r.referente_nombre ?? "",
      plan: r.plan_nombre ?? "plan de ATOM",
      asesor: nombreAsesor(acceso),
      fecha_cita: proxima ? fechaCita(proxima.inicio) : "",
      hora_cita: proxima ? horaCita(proxima.inicio) : "",
      enlace: proxima?.enlace ?? LINK_AGENDA_CAPACITACION,
      videos: LINK_VIDEOS_ACTIVACION,
    },
  };
  const datosFicha = {
    id: r.id,
    etapa: ficha.etapa,
    etapa_previa: ficha.etapa_previa,
    plazo_vence_en: ficha.plazo_vence_en,
    cita_inicio: proxima?.inicio ?? null,
    cita_id: proxima?.id ?? null,
    pago_informado_en: pago?.informado_en ?? null,
    responsable_id: ficha.responsable_id,
  };
  const responsable = ficha.responsable_id ? (nombres.deId(ficha.responsable_id) ?? "—") : null;

  return (
    <div className="grid gap-5">
      {/* Encabezado */}
      <div className="grid gap-2 pr-10">
        <div className="flex items-start gap-2">
          <h1 className="min-w-0 flex-1 text-2xl font-black tracking-tight break-words">{r.nombre ?? r.correo}</h1>
          <MenuSecundario f={datosFicha} esAdmin={esAdmin} equipo={equipo} />
        </div>
        <p className="text-sm text-muted-foreground">
          {r.tipo === "marca" ? "Marca" : "Proveedor"} · {r.plan_nombre ?? "sin plan de interés"}
          {esAdmin && r.bono_estimado != null && <> · Bono estimado {formatoPesos(r.bono_estimado)}</>}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <EtapaEtiqueta etapa={ficha.etapa} />
          <SemaforoPlazo venceEn={ficha.plazo_vence_en} ahora={ahora} />
          <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
            <Avatar nombre={responsable} className="size-6" />
            {responsable ?? (ficha.etapa === "ya_cliente" ? "No se asigna" : <span className="font-bold text-destructive">Sin asignar</span>)}
          </span>
        </div>
      </div>

      <BarraEtapas ficha={comercial} ahora={ahora} />

      {g === "no_efectivo" && (
        <div className="grid gap-1 rounded-2xl border border-white/10 bg-white/[0.03] p-3 text-sm">
          <p>
            <span className="font-bold">{tituloEtapa(ficha.etapa)}</span>
            {ficha.etapa_previa && <span className="text-muted-foreground"> · estaba en «{tituloEtapa(ficha.etapa_previa)}»</span>}
          </p>
          {ficha.no_efectivo_motivo && <p>Motivo: {tituloMotivo(ficha.no_efectivo_motivo)}</p>}
          {ficha.no_efectivo_nota && <p className="whitespace-pre-line text-muted-foreground">{ficha.no_efectivo_nota}</p>}
        </div>
      )}
      {ficha.etapa === "no_requiere_capacitacion" && ficha.no_efectivo_nota && (
        <p className="rounded-2xl border border-white/10 p-3 text-sm whitespace-pre-line text-muted-foreground">{ficha.no_efectivo_nota}</p>
      )}

      {ficha.sugerir_no_contesta && g === "proceso" && (
        <SugerenciaNoContesta id={r.id} etapa={ficha.etapa} intentos={ficha.intentos_sin_respuesta} />
      )}

      <SiguientePaso f={datosFicha} esAdmin={esAdmin} ahora={ahora} whatsapp={whatsapp} enlaceCita={LINK_AGENDA_CAPACITACION} />

      {esAdmin && etapa_automatica === null && (ficha.etapa === "en_activacion" || pago) && (
        <section className={cn("grid gap-3 rounded-3xl border p-4", pago ? "border-steel-pink/60" : "border-white/10")}>
          <h2 className="flex items-center gap-1.5 font-bold">
            <BadgeDollarSign className="size-5 text-steel-pink" aria-hidden /> Activación
          </h2>
          <p className="text-sm text-muted-foreground">
            {pago
              ? `Pago informado ${cuando(pago.informado_en, ahora)} por ${nombres.deCorreo(pago.informado_por_correo)}.`
              : "Cuando confirmes el pago, registra su activación con sus datos ya llenos."}
          </p>
          {pago?.nota && <p className="rounded-2xl border bg-dark-gunmetal/40 p-3 text-sm whitespace-pre-line">{pago.nota}</p>}
          <Link href={`/admin/activaciones/nueva?referido=${r.id}`} className={cn(buttonVariants(), "justify-self-start")}>
            Registrar activación
          </Link>
          {pago && <FormularioDescartarPago pago={pago.id} />}
        </section>
      )}

      <PestanasFicha
        pestanas={[
          {
            id: "actividad",
            titulo: "Actividad",
            contenido:
              historial.length === 0 ? (
                <p className="text-sm text-muted-foreground">Sin movimientos todavía.</p>
              ) : (
                <ol className="grid gap-2">
                  {[...historial].reverse().map((h) => (
                    <EntradaHistorial key={h.id} h={h} nombres={nombres} />
                  ))}
                </ol>
              ),
          },
          {
            id: "datos",
            titulo: "Datos del referido",
            contenido: (
              <div className="grid gap-4 text-sm sm:grid-cols-2">
                <Dato titulo="Celular (WhatsApp)">{formatoTelefono(r.telefono)}</Dato>
                <Dato titulo="Correo">{r.correo}</Dato>
                <Dato titulo="Tipo">{r.tipo === "marca" ? "Marca" : "Proveedor"}</Dato>
                <Dato titulo="Plan de interés">{r.plan_nombre ?? "—"}</Dato>
                <Dato titulo="Referente">
                  {admin ? (
                    <Link href={`/admin/referentes/${admin.referente_id}`} className="hover:underline">
                      {r.referente_nombre ?? "—"}
                    </Link>
                  ) : (
                    (r.referente_nombre ?? "—")
                  )}
                </Dato>
                <Dato titulo="Registrado">{formatoFecha(r.registrado_en)}</Dato>
                <Dato titulo="Autorizó datos">
                  {r.autorizado_en ? `${formatoFechaHoraIso(r.autorizado_en)} · versión ${r.version_politica ?? "—"}` : "—"}
                </Dato>
                <Dato titulo="En esta etapa desde">{formatoFechaHoraIso(new Date(enEtapaDesde(ficha)).toISOString())}</Dato>
                {admin && (
                  <>
                    <Dato titulo="Cuenta Dropi">{admin.cuenta_dropi}</Dato>
                    <Dato titulo="Estado del bono">
                      <EstadoBonoEtiqueta estado={admin.estado_bono} pago={admin.pago} plazo={admin} />
                    </Dato>
                    <div className="sm:col-span-2">
                      <Link href={`/admin/referidos/${r.id}`} className="underline-offset-4 hover:underline">
                        Ver el referido en administración (bono y activación) →
                      </Link>
                    </div>
                  </>
                )}
              </div>
            ),
          },
          {
            id: "citas",
            titulo: `Tareas y citas (${agendadas.length})`,
            contenido: (
              <div className="grid gap-3 text-sm">
                {ficha.plazo_vence_en && (
                  <p className="rounded-2xl border border-white/10 p-3">
                    <span className="font-bold">Tarea:</span> {tituloEtapa(ficha.etapa)} → {textoPlazo(ficha.plazo_vence_en, ahora)} (
                    {formatoFechaHoraIso(ficha.plazo_vence_en)})
                  </p>
                )}
                {citas.length === 0 ? (
                  <p className="text-muted-foreground">Sin citas.</p>
                ) : (
                  <ol className="grid gap-2">
                    {[...citas].sort((a, b) => b.inicio.localeCompare(a.inicio)).map((c) => (
                      <li key={c.id} className="grid gap-1 rounded-2xl border border-white/10 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-medium">
                            {titulo(TIPOS_CITA, c.tipo)} · {cuando(c.inicio, ahora)}
                          </span>
                          <span className={cn("text-xs", c.estado === "agendada" ? "font-bold text-sea-green" : "text-muted-foreground")}>
                            {titulo(ESTADOS_CITA, c.estado)}
                          </span>
                        </div>
                        <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
                          {c.responsable_id && <span>Con {nombres.deId(c.responsable_id) ?? "—"}</span>}
                          {c.enlace && (
                            <a href={c.enlace} target="_blank" rel="noopener noreferrer" className="underline">
                              Enlace de la reunión
                            </a>
                          )}
                          {c.estado === "agendada" && (
                            <a href={`/admin/comercial/citas/${c.id}/ics`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                              <CalendarPlus aria-hidden /> Agregar al calendario (.ics)
                            </a>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}

/** Barra de etapas: ✓ con fecha las cumplidas, la actual con su plazo, las futuras en gris. */
function BarraEtapas({ ficha: c, ahora }: { ficha: FichaCompleta; ahora: number }) {
  const { ficha, historial } = c;
  // Cuándo llegó a cada etapa (la última vez)
  const llego = new Map<string, string>();
  for (const h of historial) {
    const d = h.detalle as { despues?: unknown };
    if (typeof d.despues === "string") llego.set(d.despues, h.creado_en);
  }
  const g = grupoEtapa(ficha.etapa);
  const referencia: Etapa | null =
    g === "no_efectivo" ? (ficha.etapa_previa ?? "nuevo") : ficha.etapa === "no_requiere_capacitacion" ? "activado" : g === "ya_cliente" ? null : ficha.etapa;
  const pos = referencia ? COLUMNAS_EMBUDO.indexOf(referencia as (typeof COLUMNAS_EMBUDO)[number]) : -1;
  const omitidas = ficha.etapa === "no_requiere_capacitacion";
  if (pos < 0) return null;

  return (
    <ol aria-label="Etapas del embudo" className="grid gap-1 rounded-2xl border border-white/10 p-3 text-sm">
      {COLUMNAS_EMBUDO.map((e, i) => {
        const hecha = i < pos || (i === pos && (g === "final" || omitidas));
        const actual = i === pos && !hecha;
        const detenida = actual && g === "no_efectivo";
        const opcional = e === "capacitacion_agendada" || e === "capacitado";
        const fecha = llego.get(e) ?? (e === "nuevo" ? ficha.creado_en : null);
        return (
          <li
            key={e}
            aria-current={actual ? "step" : undefined}
            className={cn(
              "flex items-center gap-2 rounded-xl px-2 py-1",
              actual && !detenida && "bg-sea-green/10 font-bold",
              detenida && "bg-destructive/10",
              !hecha && !actual && "text-muted-foreground/70",
            )}
          >
            <span
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded-full border text-[0.6rem]",
                hecha && "border-sea-green bg-sea-green text-dark-gunmetal",
                actual && !detenida && "border-sea-green text-sea-green",
                detenida && "border-destructive text-destructive",
                !hecha && !actual && "border-white/20",
              )}
              aria-hidden
            >
              {hecha ? <Check className="size-3" /> : detenida ? <XCircle className="size-3" /> : e === "activado" ? <Lock className="size-2.5" /> : i + 1}
            </span>
            <span className="flex-1">
              {tituloEtapa(e)}
              {opcional && <span className="font-normal text-muted-foreground"> (opcional)</span>}
              {e === "activado" && !hecha && <span className="sr-only"> (lo confirma el super admin)</span>}
            </span>
            <span className="text-xs font-normal text-muted-foreground">
              {hecha && fecha
                ? `✓ ${formatoFecha(fecha)}`
                : omitidas && i > pos
                  ? "No requiere"
                  : detenida
                    ? tituloEtapa(ficha.etapa)
                    : actual
                      ? (textoPlazo(ficha.plazo_vence_en, ahora) ?? "")
                      : ""}
            </span>
            <span className="sr-only">{hecha ? "cumplida" : actual ? "etapa actual" : "pendiente"}</span>
          </li>
        );
      })}
    </ol>
  );
}

type Nombres = ReturnType<typeof nombresEquipo>;

/** Texto legible de cada entrada del historial comercial. */
function describir(h: EntradaHistorialComercial, nombres: Nombres): string[] {
  const d = h.detalle as Record<string, unknown>;
  const s = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
  const lineas: string[] = [];
  if (typeof d.antes === "string" && typeof d.despues === "string" && (esEtapa(d.despues) || d.antes === "perdido")) {
    lineas.push(`${tituloEtapa(d.antes)} → ${tituloEtapa(d.despues)}`);
  }
  if (h.accion === "Cita actualizada") {
    lineas.push(`${titulo(TIPOS_CITA, s(d.tipo))} del ${formatoFechaHoraIso(s(d.inicio))}: ${titulo(ESTADOS_CITA, s(d.antes))} → ${titulo(ESTADOS_CITA, s(d.despues))}`);
  }
  if (h.accion === "Cita agendada") {
    lineas.push(`${titulo(TIPOS_CITA, s(d.tipo))} el ${formatoFechaHoraIso(s(d.inicio))} · con ${nombres.deCorreo(s(d.responsable))}`);
  }
  if (h.accion === "Nota" && d.tipo !== "nota") {
    lineas.push(`${titulo(TIPOS_NOTA, s(d.tipo))} · ${titulo(RESULTADOS_NOTA, s(d.resultado))}${d.intento ? ` (intento ${s(d.intento)})` : ""}`);
  }
  if (d.motivo_no_efectivo) lineas.push(`Motivo: ${tituloMotivo(s(d.motivo_no_efectivo))}`);
  if (d.responsable && typeof d.responsable === "object") {
    const r = d.responsable as { antes: unknown; despues: unknown };
    lineas.push(`Responsable: ${r.antes ? nombres.deCorreo(s(r.antes)) : "sin asignar"} → ${r.despues ? nombres.deCorreo(s(r.despues)) : "sin asignar"}`);
  }
  if (h.accion.startsWith("Pago informado:") && d.informado_por) {
    lineas.push(`Informado por ${nombres.deCorreo(s(d.informado_por))} el ${formatoFechaHoraIso(s(d.informado_en))}`);
  }
  for (const k of ["texto", "nota", "motivo"] as const) {
    if (typeof d[k] === "string" && d[k]) lineas.push(String(d[k]));
  }
  if (typeof d.nota_anterior === "string" && d.nota_anterior) lineas.push(`Antes: ${d.nota_anterior}`);
  return lineas;
}

function EntradaHistorial({ h, nombres }: { h: EntradaHistorialComercial; nombres: Nombres }) {
  const lineas = describir(h, nombres);
  return (
    <li className="grid gap-1 rounded-2xl border border-white/10 p-3 text-sm">
      <div className="flex flex-wrap justify-between gap-2">
        <span className="font-medium">{h.accion}</span>
        <span className="text-xs text-muted-foreground">
          {formatoFechaHoraIso(h.creado_en)} · {h.usuario_correo ? nombres.deCorreo(h.usuario_correo) : "Sistema"}
        </span>
      </div>
      {lineas.length > 0 && (
        <ul className="grid gap-0.5 text-muted-foreground">
          {lineas.map((l, i) => (
            <li key={i} className="whitespace-pre-line">
              {l}
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function Dato({ titulo, children }: { titulo: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{titulo}</span>
      <div className="break-words">{children}</div>
    </div>
  );
}

function NoEncontrado() {
  return (
    <div className="grid gap-2 py-6">
      <h1 className="text-xl font-black">Referido no encontrado</h1>
      <p className="text-sm text-muted-foreground">
        No existe o no está asignado a ti.{" "}
        <Link href="/admin/comercial" className="underline">
          Volver al embudo
        </Link>
      </p>
    </div>
  );
}

export function CargandoFicha() {
  return <div className="h-96 animate-pulse rounded-3xl bg-white/5" aria-busy="true" aria-label="Cargando la ficha" />;
}
