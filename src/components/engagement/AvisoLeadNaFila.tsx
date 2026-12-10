import { MotionConfig, motion } from "framer-motion";
import { BellRing, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";

/** Selo branco com escrita azul, o mesmo do popup do corretor (`LeadNovoCartao`). */
const SELO = "border-white bg-white font-semibold text-[hsl(213_67%_40%)] [.light_&]:border-primary/30";

/** "Novo lead: Fulana" → "Fulana"; título fora do padrão fica como veio. */
export function nomeDoAviso(titulo: string) {
  return titulo.replace(/^novo lead:\s*/i, "").trim() || titulo;
}

/** Corpo do aviso (0176: "meta · campanha · está na fila da roleta") vira selos. */
export function selosDoAviso(corpo?: string) {
  return (corpo ?? "").split(" · ").map((s) => s.trim()).filter(Boolean);
}

function AvisoLeadNaFila({ titulo, corpo, onAbrir, onFechar }: {
  titulo: string;
  corpo?: string;
  onAbrir: () => void;
  onFechar: () => void;
}) {
  return (
    <MotionConfig reducedMotion="user">
      <div
        role="status"
        className="relative w-[356px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border border-primary/60 bg-card p-4 text-center text-card-foreground shadow-2xl"
      >
        <button
          type="button" onClick={onFechar} aria-label="Fechar aviso"
          className="absolute right-2 top-2 rounded-full p-1 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
        {/* Mesma animação do popup do corretor (PR 320): carimbo azul com sino e duas ondas. */}
        <div className="relative mx-auto h-12 w-12">
          {[0, 0.35].map((delay) => (
            <motion.span
              key={delay} aria-hidden
              className="absolute inset-0 rounded-full border-2 border-primary"
              initial={{ scale: 0.8, opacity: 0 }}
              animate={{ scale: [0.8, 1.9], opacity: [0.8, 0] }}
              transition={{ delay, duration: 1.2, repeat: 2 }}
            />
          ))}
          <motion.div
            initial={{ scale: 2.4, rotate: -25, opacity: 0 }}
            animate={{ scale: 1, rotate: 0, opacity: 1 }}
            transition={{ delay: 0.1, type: "spring", stiffness: 300, damping: 14 }}
            className="flex h-12 w-12 items-center justify-center rounded-full bg-primary/20"
          >
            <motion.span
              animate={{ rotate: [0, -16, 16, -10, 10, 0] }}
              transition={{ delay: 0.5, duration: 0.8, repeat: 1, repeatDelay: 0.6 }}
            >
              <BellRing className="h-7 w-7 text-primary" aria-hidden />
            </motion.span>
          </motion.div>
        </div>
        <p className="mt-2 font-display text-base font-bold text-primary">Novo lead na fila</p>
        <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.35 }}>
          <p className="mt-1 break-words font-display text-lg font-bold text-highlight">{nomeDoAviso(titulo)}</p>
          {selosDoAviso(corpo).length > 0 && (
            <div className="mt-2 flex flex-wrap justify-center gap-1.5 text-xs">
              {selosDoAviso(corpo).map((s) => <Badge key={s} variant="outline" className={SELO}>{s}</Badge>)}
            </div>
          )}
          <p className="mt-2 text-xs font-semibold text-gold">Mais um lead chegando! 🔥</p>
          <div className="mt-3 flex justify-center gap-2">
            <Button size="sm" variant="outline" onClick={onFechar}>Depois</Button>
            <Button size="sm" onClick={onAbrir}>Abrir</Button>
          </div>
        </motion.div>
      </div>
    </MotionConfig>
  );
}

/**
 * Aviso do admin de lead novo na fila (0176) com a cara do popup do corretor
 * (10/12/2026). Não é modal: empilha no canto como os outros avisos e some
 * sozinho, para não travar a tela em dia de muito lead.
 */
export function avisarLeadNaFila(titulo: string, corpo: string | undefined, abrir: () => void) {
  return toast.custom((id) => (
    <AvisoLeadNaFila
      titulo={titulo} corpo={corpo}
      onFechar={() => toast.dismiss(id)}
      onAbrir={() => { toast.dismiss(id); abrir(); }}
    />
  ), { duration: 15_000 });
}
