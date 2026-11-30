import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/AuthContext";
import { getLeadById } from "@/integrations/supabase/leads";
import { lerRetornoPendente, limparRetornoPendente, pedidoNaTela } from "@/lib/retornoPendente";
import { NextActionDialog } from "./NextActionDialog";

const CONFERIR_MS = 3_000;

/**
 * Reabre o "Próxima ação" que sumiu depois do contato (30/11/2026): a página
 * recarregada na volta do WhatsApp, ou a ficha fechada sem marcar a data.
 * Marcar ou dispensar no próprio pedido encerra a pendência.
 */
export function RetornoPendenteDialog() {
  const { user } = useAuth();
  const [leadId, setLeadId] = useState<string | null>(null);

  useEffect(() => {
    if (!user?.id) return;
    const conferir = () => {
      if (document.visibilityState !== "visible" || pedidoNaTela.ativo()) return;
      setLeadId(lerRetornoPendente(user.id)?.leadId ?? null);
    };
    conferir();
    const intervalo = setInterval(conferir, CONFERIR_MS);
    document.addEventListener("visibilitychange", conferir);
    return () => {
      clearInterval(intervalo);
      document.removeEventListener("visibilitychange", conferir);
    };
  }, [user?.id]);

  const leadQuery = useQuery({
    queryKey: ["retorno-pendente", leadId],
    queryFn: () => getLeadById(leadId as string),
    enabled: Boolean(leadId),
  });

  // Lead que não existe mais ou que a pessoa não enxerga: nada a perguntar.
  useEffect(() => {
    if (leadId && leadQuery.isSuccess && !leadQuery.data) {
      limparRetornoPendente();
      setLeadId(null);
    }
  }, [leadId, leadQuery.isSuccess, leadQuery.data]);

  if (!leadId || !leadQuery.data) return null;
  return (
    <NextActionDialog
      lead={leadQuery.data}
      onClose={() => { limparRetornoPendente(); setLeadId(null); }}
    />
  );
}
