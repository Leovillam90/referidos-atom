import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";
import { BadgeDollarSign, CalendarPlus } from "lucide-react";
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
  alertaFicha,
  sePuedeContactar,
  titulo,
  tituloEtapa,
  tituloMotivo,
} from "@/lib/comercial/etapas";
import { cuando, fechaCita, horaCita, isoALocalColombia, momentoConsulta } from "@/lib/comercial/fechas";
import { PLANTILLA_POR_ETAPA, primerNombre } from "@/lib/comercial/plantillas";
import {
  nombreCorto,
  traerEquipo,
  traerFichaComercial,
  traerPlantillas,
  type EntradaHistorialComercial,
} from "@/lib/comercial/datos";
import { EncabezadoAdmin } from "../../encabezado";
import { EtapaEtiqueta, MarcaAlerta, MarcaNoContactar } from "../componentes";
import { BarraContacto } from "./contacto";
import {
  AccionesCita,
  FormularioCita,
  FormularioDescartarPago,
  FormularioEtapa,
  FormularioInformarPago,
  FormularioNoContactar,
  FormularioNota,
  FormularioSeguimiento,
} from "./formularios";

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
  // Activación: el comercial informa el pago; el super_admin la registra en el módulo
  const verActivacion = etapa_automatica === null && (ficha.etapa === "en_activacion" || pago !== null);
  const contactable = sePuedeContactar(ficha);
  const ahora = momentoConsulta();
  const correo = new Map(equipo.map((e) => [e.user_id, e.correo]));
  const alerta = alertaFicha(ficha, ahora);
  const plan = r.plan_nombre;
  const agendadas = citas.filter((c) => c.estado === "agendada").sort((a, b) => a.inicio.localeCompare(b.inicio));
  const proxima = agendadas.find((c) => new Date(c.inicio).getTime() >= ahora - 3_600_000) ?? agendadas[0];

  return (
    <>
      <ActualizadorTiempoReal tablas={["comercial_referidos", "comercial_notas", "comercial_citas", "comercial_pagos_informados", "referidos"]} canal={`comercial-${id}`} />

      <div className="grid gap-1">
        <Link href="/admin/comercial" className="text-sm text-muted-foreground hover:underline">
          ← Gestión comercial
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-black tracking-tight sm:text-3xl">{r.nombre ?? r.correo}</h1>
          <EtapaEtiqueta etapa={ficha.etapa} />
          {ficha.no_contactar && <MarcaNoContactar />}
        </div>
        <p className="text-sm text-muted-foreground">
          {ficha.etapa === "perdido"
            ? `Perdido: ${tituloMotivo(ficha.motivo_perdida)}${ficha.motivo_perdida_detalle ? ` (${ficha.motivo_perdida_detalle})` : ""} · `
            : ""}
          En esta etapa desde {formatoFecha(ficha.etapa_desde)} · registrado el {formatoFecha(r.registrado_en)}
          {ficha.responsable_id && <> · responsable: {nombreCorto(correo.get(ficha.responsable_id))}</>}
        </p>
      </div>

      {alerta.roja && (
        <div role="alert" className="rounded-3xl border border-destructive/60 bg-destructive/10 p-4 text-sm">
          <MarcaAlerta ficha={ficha} ahora={ahora} />
          <p className="mt-1">
            {alerta.vencida
              ? `La próxima acción («${ficha.proxima_accion}») era para ${cuando(ficha.proxima_accion_en!, ahora)}.`
              : `Nadie lo ha gestionado desde ${formatoFechaHoraIso(ficha.ultima_gestion_en ?? ficha.creado_en)}.`}
          </p>
        </div>
      )}

      {verActivacion && (
        <Card className={cn(pago && "border-steel-pink/60")}>
          <CardHeader>
            <CardTitle>
              <BadgeDollarSign className="mr-1.5 inline size-5 align-[-3px]" aria-hidden />
              Activación
            </CardTitle>
            <CardDescription>
              {pago
                ? `Pago informado ${cuando(pago.informado_en, ahora)} por ${nombreCorto(pago.informado_por_correo)}: falta que un super_admin registre la activación.`
                : esAdmin
                  ? "Está «En activación». Cuando confirmes el pago, registra su activación con sus datos ya llenos."
                  : "Cuando el referido pague, infórmalo aquí: los super_admin registran la activación. Tú no cambias el bono ni creas la activación."}
            </CardDescription>
          </CardHeader>
          <CardContent className="grid gap-4">
            {pago?.nota && <p className="whitespace-pre-line rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">{pago.nota}</p>}
            {esAdmin ? (
              <>
                <Link href={`/admin/activaciones/nueva?referido=${r.id}`} className={cn(buttonVariants(), "justify-self-start")}>
                  Registrar activación
                </Link>
                {pago && <FormularioDescartarPago pago={pago.id} />}
              </>
            ) : (
              !pago && <FormularioInformarPago id={r.id} />
            )}
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Contactar</CardTitle>
          <CardDescription>
            {ficha.ultimo_contacto_en
              ? `Último contacto registrado: ${cuando(ficha.ultimo_contacto_en, ahora)}.`
              : "Aún no hay ningún contacto registrado."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <BarraContacto
            referidoId={r.id}
            telefono={r.telefono}
            telefonoLegible={formatoTelefono(r.telefono)}
            noContactar={ficha.no_contactar}
            yaCliente={ficha.etapa === "ya_cliente"}
            plantillas={plantillas}
            sugerida={PLANTILLA_POR_ETAPA[ficha.etapa]}
            variables={{
              nombre: primerNombre(r.nombre),
              referente: r.referente_nombre ?? "",
              plan: plan ?? "plan de ATOM",
              asesor: nombreCorto(usuario.email),
              fecha_cita: proxima ? fechaCita(proxima.inicio) : "",
              hora_cita: proxima ? horaCita(proxima.inicio) : "",
              enlace: proxima?.enlace ?? LINK_AGENDA_CAPACITACION,
              videos: LINK_VIDEOS_ACTIVACION,
            }}
          />
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Etapa</CardTitle>
              <CardDescription>
                Está en <span className="font-bold text-foreground">{tituloEtapa(ficha.etapa)}</span>. La etapa comercial no
                cambia el estado del bono.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FormularioEtapa id={r.id} actual={ficha.etapa} automatica={etapa_automatica} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Seguimiento</CardTitle>
              <CardDescription>
                {ficha.proxima_accion && ficha.proxima_accion_en ? (
                  <span className={cn(alerta.vencida && "font-bold text-destructive")}>
                    Próxima acción: {ficha.proxima_accion} · {cuando(ficha.proxima_accion_en, ahora)}
                  </span>
                ) : (
                  "Sin próxima acción."
                )}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FormularioSeguimiento
                id={r.id}
                equipo={equipo}
                puedeAsignar={esAdmin}
                valores={{
                  responsable: ficha.responsable_id,
                  accion: ficha.proxima_accion,
                  accion_en: isoALocalColombia(ficha.proxima_accion_en),
                }}
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Citas</CardTitle>
              <CardDescription>Presentación o capacitación. Descarga el evento para tu calendario.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
              {citas.length > 0 && (
                <ol className="grid gap-3">
                  {citas.map((c) => (
                    <li key={c.id} className="grid gap-2 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-medium">
                          {titulo(TIPOS_CITA, c.tipo)} · {cuando(c.inicio, ahora)} · {c.duracion_min} min
                        </span>
                        <span className={cn("text-xs", c.estado === "agendada" ? "font-bold text-primary" : "text-muted-foreground")}>
                          {titulo(ESTADOS_CITA, c.estado)}
                        </span>
                      </div>
                      <p className="text-muted-foreground">
                        Responsable: {nombreCorto(correo.get(c.responsable_id ?? ""))}
                        {c.enlace && (
                          <>
                            {" · "}
                            <a href={c.enlace} target="_blank" rel="noopener noreferrer" className="underline">
                              enlace
                            </a>
                          </>
                        )}
                        {c.notas && <> · {c.notas}</>}
                      </p>
                      <div className="flex flex-wrap items-start gap-2">
                        {c.estado === "agendada" && (
                          <a
                            href={`/admin/comercial/citas/${c.id}/ics`}
                            className={buttonVariants({ variant: "outline", size: "sm" })}
                          >
                            <CalendarPlus aria-hidden /> Calendario (.ics)
                          </a>
                        )}
                        <AccionesCita cita={c.id} estadoActual={c.estado} />
                      </div>
                    </li>
                  ))}
                </ol>
              )}
              {!contactable ? (
                <p className="text-sm text-muted-foreground">
                  {ficha.no_contactar
                    ? "Pidió no ser contactado: no se le pueden agendar citas."
                    : "Ya era cliente de ATOM: el equipo no le agenda citas."}
                </p>
              ) : (
                <FormularioCita
                  id={r.id}
                  equipo={equipo}
                  yo={usuario.id}
                  enlacePorDefecto={LINK_AGENDA_CAPACITACION}
                  etapa={ficha.etapa}
                />
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Notas de interacción</CardTitle>
              <CardDescription>Llamadas, WhatsApp, reuniones y correos.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-5">
              <FormularioNota id={r.id} noContactar={!contactable} />
              {notas.length > 0 && (
                <ol className="grid gap-3">
                  {notas.map((n) => (
                    <li key={n.id} className="grid gap-1 rounded-2xl border bg-dark-gunmetal/40 p-3.5 text-sm">
                      <div className="flex flex-wrap justify-between gap-2">
                        <span className="font-medium">
                          {titulo(TIPOS_NOTA, n.tipo)} · {titulo(RESULTADOS_NOTA, n.resultado)}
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
            </CardContent>
          </Card>
        </div>

        <div className="grid content-start gap-6">
          <Card>
            <CardHeader>
              <CardTitle>Datos</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-4 text-sm sm:grid-cols-2">
              <Dato titulo="Celular">{formatoTelefono(r.telefono)}</Dato>
              <Dato titulo="Correo">{r.correo}</Dato>
              <Dato titulo="Tipo">
                <span className="capitalize">{r.tipo}</span>
              </Dato>
              <Dato titulo="Plan de interés">{plan ?? "—"}</Dato>
              <Dato titulo="Referente">
                {admin ? (
                  <>
                    <Link href={`/admin/referentes/${admin.referente_id}`} className="hover:underline">
                      {r.referente_nombre ?? "—"}
                    </Link>
                    <span className="block font-mono text-xs text-muted-foreground">{admin.referente?.codigo}</span>
                  </>
                ) : (
                  (r.referente_nombre ?? "—")
                )}
              </Dato>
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

          <Card>
            <CardHeader>
              <CardTitle>No contactar</CardTitle>
              <CardDescription>
                {ficha.no_contactar
                  ? `Activo desde ${formatoFechaHoraIso(ficha.no_contactar_desde)}: ${ficha.no_contactar_motivo ?? ""}`
                  : "Si el referido pide que no lo contacten, márcalo aquí: se bloquean los botones de llamar y WhatsApp."}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FormularioNoContactar id={r.id} activo={ficha.no_contactar} />
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Historial</CardTitle>
              <CardDescription>Todo lo que se hizo con este referido: quién y cuándo.</CardDescription>
            </CardHeader>
            <CardContent>
              {historial.length === 0 ? (
                <p className="py-4 text-sm text-muted-foreground">Sin movimientos todavía.</p>
              ) : (
                <ol className="grid gap-3">
                  {historial.map((h) => (
                    <EntradaHistorial key={h.id} h={h} />
                  ))}
                </ol>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </>
  );
}

/** Texto legible de cada entrada del historial comercial. */
function describir(h: EntradaHistorialComercial): string[] {
  const d = h.detalle as Record<string, unknown>;
  const s = (v: unknown) => (v === null || v === undefined || v === "" ? "—" : String(v));
  const lineas: string[] = [];
  if (typeof d.antes === "string" && typeof d.despues === "string" && (h.accion.includes("etapa") || h.accion.startsWith("Etapa"))) {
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
    lineas.push(`Responsable: ${s(r.antes)} → ${s(r.despues)}`);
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
