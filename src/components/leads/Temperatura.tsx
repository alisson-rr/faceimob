import { useContext, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/shared";
import { toast } from "@/components/ui/sonner";
import { describeError } from "@/lib/supabaseError";
import { cn } from "@/lib/utils";
import {
  adiarTemperatura, marcarTemperatura, temperaturaInfo, TEMPERATURAS, type Temperatura,
} from "@/integrations/supabase/temperatura";

/** Selo do card: 🔥 Quente, 🌤 Morno, ❄ Frio. Sem temperatura, nada. */
export function TemperaturaSelo({ temperatura, className }: { temperatura?: string | null; className?: string }) {
  const info = temperaturaInfo(temperatura);
  if (!info) return null;
  return (
    <StatusBadge tone={info.tone} className={className}>
      <span aria-hidden>{info.emoji}</span> {info.label}
    </StatusBadge>
  );
}

const corDoBotao: Record<Temperatura, string> = {
  quente: "border-destructive/50 bg-destructive/10 hover:bg-destructive/20 text-destructive",
  morno: "border-warning/50 bg-warning/10 hover:bg-warning/20 text-warning",
  frio: "border-info/50 bg-info/10 hover:bg-info/20 text-info",
};

/**
 * Os três botões. Um clique resolve: grava, move o funil (no banco) e avisa.
 * `compacto` é a versão da ficha do lead, para trocar a temperatura depois.
 */
export function BotoesDeTemperatura({
  leadId, atual, compacto = false, onMarcado,
}: {
  leadId: string;
  atual?: string | null;
  compacto?: boolean;
  onMarcado?: (t: Temperatura) => void;
}) {
  // Sem provider (testes da ficha), só não recarrega: o realtime de leads cobre.
  const qc = useContext(QueryClientContext);
  const [salvando, setSalvando] = useState<Temperatura | null>(null);

  const marcar = async (t: Temperatura) => {
    if (salvando) return;
    setSalvando(t);
    try {
      const r = await marcarTemperatura(leadId, t);
      const info = temperaturaInfo(t);
      toast.success(`${info?.emoji} Lead marcado como ${info?.label.toLowerCase()}`, {
        description: r?.moveu ? "O funil já foi atualizado." : undefined,
      });
      await qc?.invalidateQueries({ queryKey: ["leads"] });
      onMarcado?.(t);
    } catch (e) {
      toast.error("Não deu para marcar a temperatura", { description: describeError(e, "Tente de novo.") });
    } finally {
      setSalvando(null);
    }
  };

  return (
    <div className={cn("grid grid-cols-3", compacto ? "gap-1.5" : "gap-3")} role="group" aria-label="Temperatura do lead">
      {TEMPERATURAS.map((t) => (
        <Button
          key={t.value}
          type="button"
          variant="outline"
          aria-pressed={atual === t.value}
          disabled={salvando !== null}
          onClick={() => void marcar(t.value)}
          className={cn(
            "flex border font-semibold",
            compacto ? "h-8 gap-1 text-xs" : "h-24 flex-col gap-1 text-base",
            corDoBotao[t.value],
            atual === t.value && "ring-2 ring-current",
          )}
        >
          <span aria-hidden className={compacto ? "text-sm" : "text-3xl"}>{t.emoji}</span>
          {salvando === t.value ? "Salvando…" : t.label}
        </Button>
      ))}
    </div>
  );
}

/**
 * "Como está esse lead?" — para o corretor dono do lead. Um clique em Frio,
 * Morno ou Quente resolve; "Ainda não falei" adia 24 h.
 */
export function TemperaturaPopup({
  lead, posicao, onResolvido,
}: {
  lead: { id: string; nome: string } | null;
  /** "2 de 5" no popup de entrada; ausente quando abriu pela ficha. */
  posicao?: { atual: number; total: number };
  /** Chamado ao marcar, adiar ou fechar. */
  onResolvido: () => void;
}) {
  const [adiando, setAdiando] = useState(false);

  const adiar = async () => {
    if (!lead || adiando) return;
    setAdiando(true);
    try {
      await adiarTemperatura(lead.id);
      toast("Tudo bem — pergunto de novo amanhã.");
      onResolvido();
    } catch (e) {
      toast.error("Não deu para adiar", { description: describeError(e, "Tente de novo.") });
    } finally {
      setAdiando(false);
    }
  };

  return (
    <Dialog open={!!lead} onOpenChange={(aberto) => { if (!aberto) onResolvido(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="text-xl">Como está esse lead?</DialogTitle>
          <DialogDescription>
            <span className="font-semibold text-foreground">{lead?.nome}</span>
            {posicao && posicao.total > 1 && <span className="ml-2 text-xs">· {posicao.atual} de {posicao.total}</span>}
          </DialogDescription>
        </DialogHeader>
        {lead && <BotoesDeTemperatura key={lead.id} leadId={lead.id} onMarcado={onResolvido} />}
        <Button type="button" variant="ghost" className="w-full" disabled={adiando} onClick={() => void adiar()}>
          {adiando ? "Salvando…" : "Ainda não falei"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}
