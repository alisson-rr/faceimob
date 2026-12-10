import { MotionConfig, motion } from "framer-motion";
import { FileSearch, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/sonner";

/**
 * Avisos de documentação (10/12/2026): enviada para conferência, aprovada e
 * enviada ao CCA, e dossiê na esteira da CCA. O nome do evento sai do título.
 */
export const KINDS_DE_DOCUMENTO = new Set(["document_review_requested", "document_review_approved", "cca_pending"]);

/** Só a conferência pede ação de conferir; os outros só abrem o negócio. */
export const rotuloDoBotao = (kind: string) => (kind === "document_review_requested" ? "Conferir" : "Abrir");

/** "Análise enviada para conferência: FULANA" → evento e cliente; sem ":" fica tudo no evento. */
export function partesDoTitulo(titulo: string) {
  const i = titulo.indexOf(":");
  if (i < 0) return { evento: titulo.trim(), cliente: "" };
  return { evento: titulo.slice(0, i).trim(), cliente: titulo.slice(i + 1).trim() };
}

/** "Corretor X · Status Y: obs" → uma linha por parte. */
export function linhasDoCorpo(corpo?: string) {
  return (corpo ?? "").split(" · ").map((s) => s.trim()).filter(Boolean);
}

const VERDE_AGUA = "hsl(160 69% 37%)";

function AvisoDocumento({ titulo, corpo, botao, onAbrir, onFechar }: {
  titulo: string;
  corpo?: string;
  botao: string;
  onAbrir: () => void;
  onFechar: () => void;
}) {
  const { evento, cliente } = partesDoTitulo(titulo);
  return (
    <MotionConfig reducedMotion="user">
      <div
        role="status"
        style={{ borderColor: VERDE_AGUA }}
        className="relative w-[356px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-2xl border bg-card p-4 text-card-foreground shadow-2xl"
      >
        <button
          type="button" onClick={onFechar} aria-label="Fechar aviso"
          className="absolute right-2 top-2 rounded-full p-1 text-muted-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
        {/* Visual próprio, sem carimbo nem ondas (marca do aprovado e do lead):
            documento verde-água que desliza para dentro e barra do tempo no rodapé. */}
        <div className="flex items-start gap-3 pr-5">
          <div className="flex h-14 w-12 shrink-0 items-center justify-center rounded-xl bg-[hsl(160_69%_37%/0.18)]">
            <motion.span
              initial={{ y: -14, opacity: 0 }}
              animate={{ y: 0, opacity: 1 }}
              transition={{ type: "spring", stiffness: 260, damping: 16 }}
            >
              <FileSearch className="h-7 w-7 text-[hsl(160_60%_58%)]" aria-hidden />
            </motion.span>
          </div>
          <div className="min-w-0 text-left">
            <p className="text-xs font-semibold text-[hsl(160_60%_58%)]">{evento}</p>
            {cliente && <p className="mt-0.5 break-words font-display text-base font-bold">{cliente}</p>}
            {linhasDoCorpo(corpo).map((l) => (
              <p key={l} className="mt-0.5 break-words text-xs text-muted-foreground">{l}</p>
            ))}
          </div>
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" variant="outline" onClick={onFechar}>Depois</Button>
          <Button size="sm" onClick={onAbrir} style={{ backgroundColor: VERDE_AGUA }} className="text-white hover:opacity-90">
            {botao}
          </Button>
        </div>
        <motion.div
          aria-hidden
          className="absolute bottom-0 left-0 h-[3px] bg-[hsl(160_60%_58%)]"
          initial={{ width: "0%" }}
          animate={{ width: "100%" }}
          transition={{ duration: 12, ease: "linear" }}
        />
      </div>
    </MotionConfig>
  );
}

/** Aviso de documentação enviada, no canto e sem travar a tela, some em 12 s. */
export function avisarDocumento(titulo: string, corpo: string | undefined, abrir: () => void, botao = "Abrir") {
  return toast.custom((id) => (
    <AvisoDocumento
      titulo={titulo} corpo={corpo} botao={botao}
      onFechar={() => toast.dismiss(id)}
      onAbrir={() => { toast.dismiss(id); abrir(); }}
    />
  ), { duration: 12_000 });
}
