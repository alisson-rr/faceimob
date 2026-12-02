import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { dbError } from "@/lib/supabaseError";

/**
 * Ordem do menu lateral (0373): o admin define, vale para todos. Guarda só as
 * rotas (`url`); quem vê cada item segue sendo a matriz de permissões.
 */
const db = supabase as unknown as SupabaseClient;
const CHAVE = ["menu-ordem"] as const;

/**
 * Ordena pela lista salva; o que não está nela vem depois, na ordem do código —
 * rota nova nunca some do menu.
 */
export function ordenarPelaLista<T extends { url: string }>(itens: T[], ordem: readonly string[]): T[] {
  const posicao = new Map(ordem.map((url, i) => [url, i]));
  return itens
    .map((item, i) => ({ item, chave: posicao.get(item.url) ?? ordem.length + i }))
    .sort((a, b) => a.chave - b.chave)
    .map((x) => x.item);
}

/** Move `url` uma casa para cima (-1) ou para baixo (+1) dentro de `urls`. */
export function moverNaLista(urls: readonly string[], url: string, sentido: -1 | 1): string[] {
  const lista = [...urls];
  const i = lista.indexOf(url);
  const j = i + sentido;
  if (i < 0 || j < 0 || j >= lista.length) return lista;
  [lista[i], lista[j]] = [lista[j], lista[i]];
  return lista;
}

export function useOrdemDoMenu() {
  return useQuery({
    queryKey: CHAVE,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<string[]> => {
      const { data, error } = await db.from("menu_ordem").select("ordem").maybeSingle();
      if (error) throw dbError("menu_ordem", error);
      const ordem = (data as { ordem?: unknown } | null)?.ordem;
      return Array.isArray(ordem) ? ordem.filter((u): u is string => typeof u === "string") : [];
    },
  });
}

export function useSalvarOrdemDoMenu() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ordem: string[]) => {
      const { error } = await db.from("menu_ordem").upsert({ id: true, ordem }, { onConflict: "id" });
      if (error) throw dbError("salvar a ordem do menu", error);
    },
    onMutate: async (ordem) => {
      await queryClient.cancelQueries({ queryKey: CHAVE });
      const antes = queryClient.getQueryData<string[]>(CHAVE);
      queryClient.setQueryData(CHAVE, ordem);
      return { antes };
    },
    onError: (_e, _o, ctx) => queryClient.setQueryData(CHAVE, ctx?.antes ?? []),
  });
}
