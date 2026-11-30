/**
 * Casos de prueba de las reglas del CORREO de los clientes (activaciones).
 * Los usan "npm test" (tests/correo.test.ts, también contra la base con
 * public.problema_correo) y "npm run verificar" (contra la base real).
 * "temporal" depende de la lista editable de /admin/reglas: esos casos
 * usan dominios de la lista inicial.
 */
import type { MotivoCorreo } from "./correo-valido";

export type CasoCorreo = { texto: string; motivo: MotivoCorreo | null; sugerencia?: string; nota: string };

export const CASOS_CORREO: CasoCorreo[] = [
  // Válidos
  { texto: "ana.perez@gmail.com", motivo: null, nota: "Gmail" },
  { texto: "  Ana.Perez@Gmail.COM ", motivo: null, nota: "mayúsculas y espacios a los lados" },
  { texto: "mailto:ventas@empresa-real.com.co", motivo: null, nota: "con mailto:" },
  { texto: "juan_carlos+atom@hotmail.es", motivo: null, nota: "Hotmail España con +" },
  { texto: "cliente@yahoo.com.mx", motivo: null, nota: "Yahoo México" },
  { texto: "maria@ymail.com", motivo: null, nota: "ymail existe (no es error de gmail)" },
  { texto: "pedro@mail.com", motivo: null, nota: "mail.com existe" },
  { texto: "tienda@miempresa.co", motivo: null, nota: ".co de Colombia" },
  // Obligatorio, espacios y formato
  { texto: "", motivo: "vacio", nota: "vacío" },
  { texto: "ana perez@gmail.com", motivo: "espacios", nota: "espacio en medio" },
  { texto: "ana@gmail .com", motivo: "espacios", nota: "espacio en el dominio" },
  { texto: "anagmail.com", motivo: "formato", nota: "sin @" },
  { texto: "ana@gmail", motivo: "formato", nota: "sin .ext" },
  { texto: "ana@@gmail.com", motivo: "formato", nota: "dos @" },
  { texto: "ana..perez@gmail.com", motivo: "formato", nota: "puntos seguidos" },
  { texto: ".ana@gmail.com", motivo: "formato", nota: "empieza con punto" },
  { texto: "ana@-gmail.com", motivo: "formato", nota: "dominio empieza con guion" },
  { texto: "ana@gmail.c", motivo: "formato", nota: "extensión de 1 letra" },
  { texto: "añá@gmail.com", motivo: "formato", nota: "tildes en el usuario" },
  // De prueba
  { texto: "test@gmail.com", motivo: "prueba", nota: "test@" },
  { texto: "prueba1@hotmail.com", motivo: "prueba", nota: "prueba1@" },
  { texto: "ejemplo@outlook.com", motivo: "prueba", nota: "ejemplo@" },
  { texto: "correo@correo.com", motivo: "prueba", nota: "correo@correo.com" },
  { texto: "ana@example.com", motivo: "prueba", nota: "@example.com" },
  { texto: "ana@prueba.co", motivo: "prueba", nota: "@prueba.co" },
  { texto: "aaa@gmail.com", motivo: "prueba", nota: "aaa@" },
  { texto: "ana@tienda.test", motivo: "prueba", nota: "terminación reservada .test" },
  // Mal escritos (con la corrección)
  { texto: "ana@gmial.com", motivo: "mal_escrito", sugerencia: "ana@gmail.com", nota: "gmial" },
  { texto: "ana@hotmial.com", motivo: "mal_escrito", sugerencia: "ana@hotmail.com", nota: "hotmial" },
  { texto: "ana@gmail.co", motivo: "mal_escrito", sugerencia: "ana@gmail.com", nota: "gmail.co" },
  { texto: "ana@gmail.con", motivo: "mal_escrito", sugerencia: "ana@gmail.com", nota: "gmail.con" },
  { texto: "ana@hotmail.co", motivo: "mal_escrito", sugerencia: "ana@hotmail.com", nota: "hotmail.co" },
  { texto: "ana@gmail.es", motivo: "mal_escrito", sugerencia: "ana@gmail.com", nota: "gmail solo existe en .com" },
  { texto: "ana@gnail.com", motivo: "mal_escrito", sugerencia: "ana@gmail.com", nota: "una letra cambiada" },
  { texto: "ana@hotmal.es", motivo: "mal_escrito", sugerencia: "ana@hotmail.es", nota: "conserva el .es" },
  { texto: "ana@outlok.com", motivo: "mal_escrito", sugerencia: "ana@outlook.com", nota: "outlok" },
  { texto: "ana@yahooo.com", motivo: "mal_escrito", sugerencia: "ana@yahoo.com", nota: "yahooo" },
  { texto: "ana@hotamil.com", motivo: "mal_escrito", sugerencia: "ana@hotmail.com", nota: "letras invertidas" },
  { texto: "ana@miempresa.con", motivo: "mal_escrito", sugerencia: "ana@miempresa.com", nota: ".con en cualquier dominio" },
  // Temporales (lista inicial)
  { texto: "ana@yopmail.com", motivo: "temporal", nota: "yopmail" },
  { texto: "ana@mailinator.com", motivo: "temporal", nota: "mailinator" },
  { texto: "ana@sub.guerrillamail.com", motivo: "temporal", nota: "subdominio de uno temporal" },
];
