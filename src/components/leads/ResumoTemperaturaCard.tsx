import { useQuery } from "@tanstack/react-query";
import { Thermometer } from "lucide-react";
import { SectionCard, StatusBadge } from "@/components/shared";
import { num } from "@/lib/format";
import { resumoTemperaturaPorCorretor } from "@/integrations/supabase/temperatura";

/**
 * Para o gerente (0377): por corretor, quantos leads seguem sem temperatura há
 * mais de 24 h — quem não está respondendo "Como está esse lead?". O recorte de
 * equipe é o do banco (`auth_visible_profiles`).
 */
export function ResumoTemperaturaCard() {
  const resumo = useQuery({
    queryKey: ["leads", "temperatura", "resumo"],
    queryFn: resumoTemperaturaPorCorretor,
    staleTime: 60_000,
  });
  const linhas = resumo.data ?? [];
  const pendentes = linhas.reduce((t, l) => t + l.sem_temperatura_24h, 0);

  return (
    <SectionCard
      title="Temperatura dos leads"
      icon={Thermometer}
      description="Leads sem temperatura há mais de 24 h, por corretor."
    >
      {resumo.isPending ? (
        <p className="text-sm text-muted-foreground">Carregando…</p>
      ) : resumo.isError ? (
        <p className="text-sm text-destructive">Não deu para carregar o resumo agora.</p>
      ) : linhas.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nenhum lead em atendimento na equipe.</p>
      ) : (
        <>
          <p className="mb-2 text-sm">
            {pendentes === 0 ? "Todos os leads parados já têm temperatura." : <><strong>{num(pendentes)}</strong> lead(s) esperando temperatura há mais de 24 h.</>}
          </p>
          <ul className="divide-y divide-border">
            {linhas.map((l) => (
              <li key={l.corretor_id} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
                <span className="min-w-0 flex-1 truncate font-medium">{l.corretor}</span>
                {l.sem_temperatura_24h > 0
                  ? <StatusBadge tone="danger">{num(l.sem_temperatura_24h)} sem temperatura</StatusBadge>
                  : <StatusBadge tone="success">Em dia</StatusBadge>}
                <span className="text-xs text-muted-foreground tabular-nums" aria-label={`${l.quentes} quentes, ${l.mornos} mornos, ${l.frios} frios`}>
                  🔥 {num(l.quentes)} · 🌤 {num(l.mornos)} · ❄ {num(l.frios)}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
    </SectionCard>
  );
}
