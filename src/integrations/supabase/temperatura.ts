import type { SupabaseClient } from "@supabase/supabase-js";
import { supabase } from "./client";
import { dbError } from "@/lib/supabaseError";

/**
 * Temperatura do lead (0377): o corretor diz se o lead está frio, morno ou
 * quente, e o banco move o funil sozinho (Quente → Interesse confirmado,
 * Morno → Interesse inicial, Frio fica) sem nunca voltar etapa.
 *
 * As RPCs ainda não estão no `types.ts` gerado, daí o cliente sem tipo.
 */
const untyped = supabase as unknown as SupabaseClient;

export type Temperatura = "frio" | "morno" | "quente";

export const TEMPERATURAS: { value: Temperatura; label: string; emoji: string; tone: "info" | "warning" | "danger" }[] = [
  { value: "quente", label: "Quente", emoji: "🔥", tone: "danger" },
  { value: "morno", label: "Morno", emoji: "🌤", tone: "warning" },
  { value: "frio", label: "Frio", emoji: "❄", tone: "info" },
];

export const temperaturaInfo = (valor?: string | null) =>
  TEMPERATURAS.find((t) => t.value === valor) ?? null;

/** Quantos leads o popup de entrada pergunta em seguida — não pode virar muralha. */
export const MAX_POPUPS_NA_ENTRADA = 5;

export type LeadSemTemperatura = { id: string; full_name: string; funnel_stage: string; na_etapa_desde: string };

export type ResumoTemperatura = {
  corretor_id: string;
  corretor: string;
  sem_temperatura_24h: number;
  quentes: number;
  mornos: number;
  frios: number;
};

const falhou = (label: string, error: { message?: string; code?: string } | null) => {
  if (error) throw dbError(label, error);
};

export async function marcarTemperatura(leadId: string, temperatura: Temperatura) {
  const { data, error } = await untyped.rpc("marcar_temperatura_lead", { p_lead_id: leadId, p_temperatura: temperatura });
  falhou("marcar temperatura", error);
  return data as { temperatura: Temperatura; funnel_stage: string; moveu: boolean };
}

export async function adiarTemperatura(leadId: string) {
  const { error } = await untyped.rpc("adiar_temperatura_lead", { p_lead_id: leadId });
  falhou("adiar temperatura", error);
}

/** Leads do corretor logado que pedem a pergunta agora (ou só `leadId`). */
export async function listarLeadsSemTemperatura(leadId?: string): Promise<LeadSemTemperatura[]> {
  const { data, error } = await untyped.rpc("leads_sem_temperatura", leadId ? { p_lead_id: leadId } : {});
  falhou("leads sem temperatura", error);
  return (data ?? []) as LeadSemTemperatura[];
}

export async function resumoTemperaturaPorCorretor(): Promise<ResumoTemperatura[]> {
  const { data, error } = await untyped.rpc("resumo_temperatura_por_corretor");
  falhou("resumo de temperatura", error);
  return (data ?? []) as ResumoTemperatura[];
}

/** A fila do popup de entrada: no máximo cinco, na ordem do banco (mais antigo primeiro). */
export const filaDaEntrada = <T,>(leads: T[], max = MAX_POPUPS_NA_ENTRADA): T[] => leads.slice(0, Math.max(0, max));

/** Filtro da barra de cima: "todas", "sem" (ainda sem resposta) ou a temperatura. */
export const passaTemperatura = (lead: { temperatura?: string | null }, filtro: string): boolean =>
  filtro === "todas" || (filtro === "sem" ? !lead.temperatura : lead.temperatura === filtro);

/** Uma vez por sessão do navegador: recarregar a página não repete a rodada da entrada. */
export const chaveDaEntrada = (userId: string) => `faceimob-temperatura-entrada:${userId}`;
