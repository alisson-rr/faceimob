import { MotionConfig, motion } from "framer-motion";
import { BellRing, ExternalLink, HandMetal, Timer } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatCountdown } from "@/integrations/supabase/leads";

/** Selo branco com escrita azul (09/12/2026), igual nos dois temas. */
// Azul fixo da marca (o primário do tema claro): o do tema escuro é claro
// demais sobre o branco e não passa de 3:1.
const SELO = "border-white bg-white font-semibold text-[hsl(213_67%_40%)] [.light_&]:border-primary/30";

export type LeadDoCartao = {
  full_name: string | null;
  phone: string | null;
  campaign_name: string | null;
  utm_source: string | null;
  form_id: string | null;
};

/**
 * Popup de lead novo (09/12/2026): a animação do card de aprovação — carimbo
 * que entra girando e duas ondas —, em azul, com o sino e o botão "Pegar lead".
 * Só apresentação; quem escuta a roleta e pega o lead é o `NewLeadNotifier`.
 */
export function LeadNovoCartao({
  lead, assigned, secondsLeft, claiming, podeAbrirLeads, onFechar, onPegar, onAbrirLeads,
}: {
  lead: LeadDoCartao | null;
  assigned: boolean;
  secondsLeft: number | null;
  claiming: boolean;
  podeAbrirLeads: boolean;
  onFechar: () => void;
  onPegar: () => void;
  onAbrirLeads: () => void;
}) {
  return (
    <Dialog open={!!lead} onOpenChange={(v) => !v && onFechar()}>
      <DialogContent className="max-w-sm overflow-hidden border-primary/60 text-center sm:rounded-2xl">
        <MotionConfig reducedMotion="user">
          {/* Mesma animação do card de aprovação (09/12/2026), em azul e com o
              sino: o carimbo entra girando e duas ondas saem dele. */}
          <div className="relative mx-auto mt-2 h-16 w-16">
            {[0, 0.35].map((delay) => (
              <motion.span
                key={delay}
                aria-hidden
                className="absolute inset-0 rounded-full border-2 border-primary"
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: [0.8, 1.9], opacity: [0.8, 0] }}
                transition={{ delay, duration: 1.2, repeat: 3 }}
              />
            ))}
            <motion.div
              initial={{ scale: 2.6, rotate: -25, opacity: 0 }}
              animate={{ scale: 1, rotate: 0, opacity: 1 }}
              transition={{ delay: 0.2, type: "spring", stiffness: 300, damping: 14 }}
              className="flex h-16 w-16 items-center justify-center rounded-full bg-primary/20"
            >
              <motion.span
                animate={{ rotate: [0, -16, 16, -10, 10, 0] }}
                transition={{ delay: 0.6, duration: 0.8, repeat: 2, repeatDelay: 0.6 }}
              >
                <BellRing className="h-9 w-9 text-primary" aria-hidden />
              </motion.span>
            </motion.div>
          </div>
          <DialogHeader className="items-center text-center sm:text-center">
            <DialogTitle className="font-display text-2xl font-bold text-primary">
              {assigned ? "Lead novo é seu!" : "Novo lead na fila"}
            </DialogTitle>
            <DialogDescription>
              {assigned
                ? "Assuma o lead e fale com ele agora pelo WhatsApp ou por ligação."
                : "Um lead novo entrou na fila de distribuição."}
            </DialogDescription>
          </DialogHeader>
          {lead && (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.45 }}
              className="space-y-2"
            >
              <p className="font-display text-xl font-bold text-highlight">{lead.full_name || "Sem nome"}</p>
              <div className="flex flex-wrap justify-center gap-2 text-xs">
                {(lead.campaign_name || lead.utm_source) && (
                  <Badge variant="outline" className={SELO}>{lead.campaign_name || lead.utm_source}</Badge>
                )}
                {lead.form_id && <Badge variant="outline" className={SELO}>📋 {lead.form_id}</Badge>}
                {lead.phone && <Badge variant="outline" className={SELO}>{lead.phone}</Badge>}
              </div>
              {/* Cronômetro neutro até o último minuto: no fim ele fica vermelho. */}
              {assigned && secondsLeft !== null && (
                <p className={cn(
                  "flex items-center justify-center gap-1 text-sm font-semibold",
                  secondsLeft <= 60 ? "text-destructive" : "text-foreground",
                )}>
                  <Timer className="h-4 w-4" />
                  {secondsLeft > 0
                    ? `${formatCountdown(secondsLeft)} para atender antes de voltar à fila`
                    : "Prazo estourado — o lead está voltando para a fila"}
                </p>
              )}
              {/* 03/10/2026: corretor achava que abrir o lead já reservava. */}
              {assigned && secondsLeft !== 0 && (
                <p className="text-xs text-muted-foreground">
                  O lead só fica com você quando você clica em <strong className="text-foreground">"Pegar lead"</strong>.
                  Abrir ou deixar para depois não segura o lead.
                </p>
              )}
            </motion.div>
          )}
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.7 }}>
            <DialogFooter className="mt-4 gap-2 sm:justify-center">
              <Button variant="outline" onClick={onFechar}>Depois</Button>
              {assigned ? (
                <Button variant="highlight" size="lg" onClick={onPegar} disabled={claiming || secondsLeft === 0}>
                  <HandMetal className="mr-1 h-4 w-4" /> {claiming ? "Pegando..." : "Pegar lead"}
                </Button>
              ) : podeAbrirLeads ? (
                <Button onClick={onAbrirLeads}>
                  <ExternalLink className="mr-1 h-4 w-4" /> Abrir leads
                </Button>
              ) : null}
            </DialogFooter>
          </motion.div>
        </MotionConfig>
      </DialogContent>
    </Dialog>
  );
}
