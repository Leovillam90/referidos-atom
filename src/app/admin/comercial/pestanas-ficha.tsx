"use client";

import { Tabs } from "@base-ui/react/tabs";
import { cn } from "@/lib/utils";

/** Pestañas de la ficha (Actividad, Datos del referido, Tareas y citas). El contenido viene del servidor. */
export function PestanasFicha({ pestanas }: { pestanas: { id: string; titulo: string; contenido: React.ReactNode }[] }) {
  return (
    <Tabs.Root defaultValue={pestanas[0]?.id} className="grid gap-3">
      <Tabs.List className="relative flex gap-1 overflow-x-auto border-b border-white/10">
        {pestanas.map((p) => (
          <Tabs.Tab
            key={p.id}
            value={p.id}
            className={cn(
              "h-10 shrink-0 px-3 text-sm whitespace-nowrap text-muted-foreground outline-none",
              "focus-visible:rounded-lg focus-visible:ring-2 focus-visible:ring-sea-green data-[active]:font-bold data-[active]:text-foreground",
            )}
          >
            {p.titulo}
          </Tabs.Tab>
        ))}
        <Tabs.Indicator className="absolute bottom-0 left-(--active-tab-left) h-0.5 w-(--active-tab-width) rounded-full bg-sea-green transition-all duration-200" />
      </Tabs.List>
      {pestanas.map((p) => (
        <Tabs.Panel key={p.id} value={p.id} className="outline-none">
          {p.contenido}
        </Tabs.Panel>
      ))}
    </Tabs.Root>
  );
}
