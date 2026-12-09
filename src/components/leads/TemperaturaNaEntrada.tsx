import { useEffect, useState } from "react";
import { useAuth } from "@/contexts/AuthContext";
import { chaveDaEntrada, filaDaEntrada, listarLeadsSemTemperatura, type LeadSemTemperatura } from "@/integrations/supabase/temperatura";
import { TemperaturaPopup } from "./Temperatura";

/**
 * Ao entrar no CRM, pergunta a temperatura dos leads do corretor que pedem
 * resposta — um por vez, no máximo cinco seguidos (`MAX_POPUPS_NA_ENTRADA`).
 * Espera o popup de boas-vindas e o aviso de lead novo saírem da frente.
 */
export function TemperaturaNaEntrada({ paused = false }: { paused?: boolean }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;
  const [fila, setFila] = useState<LeadSemTemperatura[]>([]);
  const [indice, setIndice] = useState(0);

  useEffect(() => {
    if (!userId) return;
    try {
      if (sessionStorage.getItem(chaveDaEntrada(userId))) return;
    } catch {
      return;
    }
    let vivo = true;
    // Depois do popup de boas-vindas abrir (800 ms): ele passa na frente. A
    // marca da sessão só entra aqui: o efeito duplo do StrictMode não a gasta.
    const timer = setTimeout(() => {
      try { sessionStorage.setItem(chaveDaEntrada(userId), "1"); } catch { /* segue sem a marca */ }
      listarLeadsSemTemperatura()
        .then((leads) => { if (vivo) setFila(filaDaEntrada(leads)); })
        // Sem a lista a entrada segue normal; a pergunta volta na ficha do lead.
        .catch(() => undefined);
    }, 1500);
    return () => { vivo = false; clearTimeout(timer); };
  }, [userId]);

  const atual = !paused ? fila[indice] : undefined;

  return (
    <TemperaturaPopup
      lead={atual ? { id: atual.id, nome: atual.full_name } : null}
      posicao={{ atual: indice + 1, total: fila.length }}
      onResolvido={() => setIndice((i) => i + 1)}
    />
  );
}
