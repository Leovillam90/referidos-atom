import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { BadgeDollarSign, CalendarPlus, Lock } from "lucide-react";
import { ActualizadorTiempoReal } from "@/components/actualizador-tiempo-real";
import { EstadoBonoEtiqueta } from "@/components/estado-bono";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { traerReferido, verificarSuperAdmin } from "@/lib/datos-admin";
import { formatoFecha, formatoFechaHoraIso } from "@/lib/formato";
import { formatoTelefono } from "@/lib/telefono";
import { exigirAccesoComercial } from "@/lib/comercial/acceso";
import { cn } from "@/lib/utils";
import { LINK_AGENDA_CAPACITACION, LINK_VIDEOS_ACTIVACION } from "@/lib/config-programa";
import {
  ESTADOS_CITA,
  RESULTADOS_NOTA,
  TIPOS_CITA,
  TIPOS_NOTA,
  gestionTerminada,
  sePuedeContactar,
  titulo,
  tituloEtapa,
  tituloMotivo,
} from "@/lib/comercial/etapas";
import { cuando, fechaCita, horaCita, momentoConsulta } from "@/lib/comercial/fechas";
import { PLANTILLA_POR_ETAPA, primerNombre } from "@/lib/comercial/plantillas";
import {
  nombreCorto,
  traerEquipo,
  traerFichaComercial,
  traerPlantillas,
  type EntradaHistorialComercial,
} from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../../encabezado";
import { EtapaEtiqueta, MarcaNoContactar, SemaforoPlazo } from "../componentes";
import { BotonPrincipal, BotonWhatsApp, MenuSecundario } from "../gestion";
import { FormularioDescartarPago, FormularioResponsable } from "./formularios";

export const metadata: Metadata = { title: "Ficha comercial · Referidos ATOM" };

export default function PaginaFichaComercial({ params }: PageProps<"/admin/comercial/[id]">) {
  return (
    <EncabezadoAdmin comercial>
      <Suspense fallback={<div className="h-96 animate-pulse rounded-3xl bg-muted" aria-busy="true" />}>
        {params.then(({ id }) => (
          <Contenido id={id} />
        ))}
      </Suspense>
    </EncabezadoAdmin>
  );
}

async function Contenido({ id }: { id: string }) {
  const { supabase, usuario, rol } = await exigirAccesoComercial();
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
  const { referido: r, ficha, notas, citas, historial, etapa_automatica, pago_informado: pago } = comercial;
  const ahora = momentoConsulta();
  const correo = new Map(equipo.map((e) => [e.user_id, e.correo]));
  const terminada = gestionTerminada(ficha.etapa);
  const contactable = sePuedeContactar(ficha);
  const agendadas = citas.filter((c) => c.estado === "agendada").sort((a, b) => a.inicio.localeCompare(b.inicio));
  const presentacion = agendadas.find((c) => c.tipo === "presentacion") ?? null;
  const variables = {
    nombre: primerNombre(r.nombre),
    referente: r.referente_nombre ?? "",
    plan: r.plan_nombre ?? "plan de ATOM",
    asesor: nombreCorto(usuario.email),
    fecha_cita: presentacion ? fechaCita(presentacion.inicio) : "",
    hora_cita: presentacion ? horaCita(presentacion.inicio) : "",
    enlace: presentacion?.enlace ?? LINK_AGENDA_CAPACITACION,
    videos: LINK_VIDEOS_ACTIVACION,
  };
  const datosAccion = {
    id: r.id,
    etapa: ficha.etapa,
    no_contactar: ficha.no_contactar,
    telefono: r.telefono,
    cita_inicio: presentacion?.inicio ?? null,
    pago_informado_en: pago?.informado_en ?? null,
  };

  return (
    <>
      <ActualizadorTiempoReal tablas={["comercial_referidos", "comercial_notas", "comercial_citas", "comercial_pagos_informados", "referidos"]} canal={`comercial-${id}`} />

      <div className="mx-auto grid w-full max-w-2xl gap-5">
        <div className="grid gap-1">
          <Link href="/admin/comercial" className="text-sm text-muted-foreground hover:underline">
            ← {esAdmin ? "Gestión comercial" : "Mis referidos"}
          </Link>
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{r.nombre ?? r.correo}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <EtapaEtiqueta etapa={ficha.etapa} />
            <SemaforoPlazo venceEn={ficha.plazo_vence_en} ahora={ahora} />
            {ficha.no_contactar && <MarcaNoContactar />}
          </div>
          <p className="text-sm text-muted-foreground">
            {r.plan_nombre ?? "Sin plan de interés"}
            {ficha.etapa === "perdido" &&
              ` · Perdido: ${tituloMotivo(ficha.motivo_perdida)}${ficha.motivo_perdida_detalle ? ` (${ficha.motivo_perdida_detalle})` : ""}`}
            {" · "}en esta etapa desde {formatoFecha(ficha.etapa_desde)}
          </p>
        </div>

        {terminada ? (
          <div role="status" className="flex items-start gap-3 rounded-3xl border border-sea-green/50 bg-sea-green/10 p-4 text-sm">
            <Lock className="mt-0.5 size-4 shrink-0" aria-hidden />
            <p>
              <span className="font-bold">Activado: terminó la gestión comercial.</span>{" "}
              {esAdmin ? "Solo puedes dejar notas." : "Esta ficha es solo de consulta."}
            </p>
          </div>
        ) : (
          <Card>
            <CardHeader className="flex-row items-start justify-between gap-2">
              <div className="grid gap-1">
                <CardTitle>Siguiente paso</CardTitle>
                {ficha.no_contactar && (
                  <CardDescription>Pidió no ser contactado ({ficha.no_contactar_motivo}): WhatsApp y citas bloqueados.</CardDescription>
                )}
              </div>
              <MenuSecundario
                id={r.id}
                etapa={ficha.etapa}
                noContactar={ficha.no_contactar}
                citaId={presentacion?.id ?? null}
                esAdmin={esAdmin}
              />
            </CardHeader>
            <CardContent className="grid gap-3">
              <BotonPrincipal
                r={datosAccion}
                enlaceCita={LINK_AGENDA_CAPACITACION}
                esAdmin={esAdmin}
                ahora={ahora}
                plantillas={plantillas}
                sugerida={PLANTILLA_POR_ETAPA[ficha.etapa]}
                variables={variables}
              />
              {/* WhatsApp también en las demás etapas (como acción secundaria) */}
              {contactable && ficha.etapa !== "nuevo" && (
                <BotonWhatsApp
                  referidoId={r.id}
                  telefono={r.telefono}
                  plantillas={plantillas}
                  sugerida={PLANTILLA_POR_ETAPA[ficha.etapa]}
                  variables={variables}
                  principal={false}
                />
              )}
            </CardContent>
          </Card>
        )}

        {terminada && esAdmin && (
          <div className="justify-self-end">
            <MenuSecundario id={r.id} etapa={ficha.etapa} noContactar={ficha.no_contactar} citaId={null} esAdmin />
          </div>
        )}

        {esAdmin && etapa_automatica === null && (ficha.etapa === "en_activacion" || pago) && (
          <Card className={cn(pago && "border-steel-pink/60")}>
            <CardHeader>
              <CardTitle>
                <BadgeDollarSign className="mr-1.5 inline size-5 align-[-3px]" aria-hidden />
                Activación
              </CardTitle>
              <CardDescription>
                {pago
                  ? `Pago informado ${cuando(pago.informado_en, ahora)} por ${nombreCorto(pago.informado_por_correo)}.`
                  : "Está «En activación». Cuando confirmes el pago, registra su activación con sus datos ya llenos."}
              </CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4">
              {pago?.nota && <p className="whitespace-pre-line rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">{pago.nota}</p>}
              <Link href={`/admin/activaciones/nueva?referido=${r.id}`} className={cn(buttonVariants(), "justify-self-start")}>
                Registrar activación
              </Link>
              {pago && <FormularioDescartarPago pago={pago.id} />}
            </CardContent>
          </Card>
        )}

        {esAdmin && ficha.etapa !== "ya_cliente" && (
          <Card>
            <CardHeader>
              <CardTitle>Responsable</CardTitle>
              <CardDescription>
                {ficha.responsable_id ? `Ahora: ${correo.get(ficha.responsable_id) ?? "—"}` : "Sin asignar."} El cambio queda en
                el historial con su motivo.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FormularioResponsable id={r.id} actual={ficha.responsable_id} equipo={equipo} />
            </CardContent>
          </Card>
        )}

        {citas.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle>Citas</CardTitle>
            </CardHeader>
            <CardContent>
              <ol className="grid gap-3">
                {citas.map((c) => (
                  <li key={c.id} className="grid gap-1 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-medium">
                        {titulo(TIPOS_CITA, c.tipo)} · {cuando(c.inicio, ahora)}
                      </span>
                      <span className={cn("text-xs", c.estado === "agendada" ? "font-bold text-primary" : "text-muted-foreground")}>
                        {titulo(ESTADOS_CITA, c.estado)}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-muted-foreground">
                      {c.enlace && (
                        <a href={c.enlace} target="_blank" rel="noopener noreferrer" className="underline">
                          Enlace de la reunión
                        </a>
                      )}
                      {c.estado === "agendada" && (
                        <a href={`/admin/comercial/citas/${c.id}/ics`} className={buttonVariants({ variant: "outline", size: "sm" })}>
                          <CalendarPlus aria-hidden /> Agregar al calendario
                        </a>
                      )}
                    </div>
                  </li>
                ))}
              </ol>
            </CardContent>
          </Card>
        )}

        <Card>
          <CardHeader>
            <CardTitle>Datos</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
            <Dato titulo="Celular">{formatoTelefono(r.telefono)}</Dato>
            <Dato titulo="Correo">{r.correo}</Dato>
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
            {admin && (
              <>
                <Dato titulo="Cuenta Dropi">{admin.cuenta_dropi}</Dato>
                <Dato titulo="Estado del bono">
                  <EstadoBonoEtiqueta estado={admin.estado_bono} pago={admin.pago} plazo={admin} />
                </Dato>
                <div className="sm:col-span-2">
                  <Link href={`/admin/referidos/${r.id}`} className="text-sm underline-offset-4 hover:underline">
                    Ver el referido en administración (bono, activación, historial del bono) →
                  </Link>
                </div>
              </>
            )}
          </CardContent>
        </Card>

        <details className="group rounded-3xl border p-4">
          <summary className="cursor-pointer text-sm font-bold">
            Notas e historial ({notas.length} {notas.length === 1 ? "nota" : "notas"})
          </summary>
          <div className="mt-4 grid gap-4">
            {notas.length > 0 && (
              <ol className="grid gap-3">
                {notas.map((n) => (
                  <li key={n.id} className="grid gap-1 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">
                    <div className="flex flex-wrap justify-between gap-2">
                      <span className="font-medium">
                        {n.tipo === "nota" ? "Nota" : `${titulo(TIPOS_NOTA, n.tipo)} · ${titulo(RESULTADOS_NOTA, n.resultado)}`}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {formatoFechaHoraIso(n.creado_en)} · {nombreCorto(n.creado_por_correo)}
                      </span>
                    </div>
                    {n.texto && <p className="whitespace-pre-line text-muted-foreground">{n.texto}</p>}
                  </li>
                ))}
              </ol>
            )}
            <h2 className="text-sm font-bold">Historial</h2>
            {historial.length === 0 ? (
              <p className="text-sm text-muted-foreground">Sin movimientos todavía.</p>
            ) : (
              <ol className="grid gap-3">
                {historial.map((h) => (
                  <EntradaHistorial key={h.id} h={h} />
                ))}
              </ol>
            )}
          </div>
        </details>
      </div>
    </>
  );
}

/** Texto legible de cada entrada del historial comercial. */
function describir(h: EntradaHistorialComercial): string[] {
  const d = h.detalle as Record<string, unknown>;
  const s = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
  const lineas: string[] = [];
  if (typeof d.antes === "string" && typeof d.despues === "string" &&
      (h.accion.includes("etapa") || h.accion.startsWith("Etapa") || h.accion === "Reabierto")) {
    lineas.push(`${tituloEtapa(d.antes)} → ${tituloEtapa(d.despues)}`);
  }
  if (h.accion === "Cita actualizada") {
    lineas.push(`${titulo(TIPOS_CITA, s(d.tipo))} del ${formatoFechaHoraIso(s(d.inicio))}: ${titulo(ESTADOS_CITA, s(d.antes))} → ${titulo(ESTADOS_CITA, s(d.despues))}`);
  }
  if (h.accion === "Cita agendada") {
    lineas.push(`${titulo(TIPOS_CITA, s(d.tipo))} el ${formatoFechaHoraIso(s(d.inicio))} (${s(d.duracion_min)} min) · responsable ${nombreCorto(s(d.responsable))}`);
  }
  if (h.accion === "Nota") lineas.push(`${titulo(TIPOS_NOTA, s(d.tipo))} · ${titulo(RESULTADOS_NOTA, s(d.resultado))}`);
  if (d.motivo_perdida) lineas.push(`Motivo: ${tituloMotivo(s(d.motivo_perdida))}${d.motivo_detalle ? ` (${s(d.motivo_detalle)})` : ""}`);
  if (d.responsable && typeof d.responsable === "object") {
    const r = d.responsable as { antes: unknown; despues: unknown };
    lineas.push(`Responsable: ${r.antes ? s(r.antes) : "sin asignar"} → ${r.despues ? s(r.despues) : "sin asignar"}`);
  }
  if (d.proxima_accion && typeof d.proxima_accion === "object") {
    const p = d.proxima_accion as { antes: unknown; despues: unknown; despues_en: unknown };
    lineas.push(
      p.despues ? `Próxima acción: ${s(p.despues)} · ${formatoFechaHoraIso(s(p.despues_en))}` : "Próxima acción quitada",
    );
  }
  if (h.accion.startsWith("Pago informado:") && d.informado_por) {
    lineas.push(`Informado por ${nombreCorto(s(d.informado_por))} el ${formatoFechaHoraIso(s(d.informado_en))}`);
  }
  for (const k of ["texto", "nota", "motivo"] as const) {
    if (typeof d[k] === "string" && d[k]) lineas.push(String(d[k]));
  }
  return lineas;
}

function EntradaHistorial({ h }: { h: EntradaHistorialComercial }) {
  return (
    <li className="grid gap-1 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">
      <div className="flex flex-wrap justify-between gap-2">
        <span className="font-medium">{h.accion}</span>
        <span className="text-xs text-muted-foreground">
          {formatoFechaHoraIso(h.creado_en)} · {h.usuario_correo ?? "Sistema"}
        </span>
      </div>
      <ul className="grid gap-0.5 text-muted-foreground">
        {describir(h).map((l, i) => (
          <li key={i} className="whitespace-pre-line">
            {l}
          </li>
        ))}
      </ul>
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
    <Card>
      <CardHeader>
        <CardTitle>Referido no encontrado</CardTitle>
        <CardDescription>
          <Link href="/admin/comercial" className="underline">
            Volver a gestión comercial
          </Link>
        </CardDescription>
      </CardHeader>
    </Card>
  );
}
