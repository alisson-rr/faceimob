import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Link2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { WhatsAppIcon } from "@/components/ui/whatsapp-icon";
import { toast } from "@/components/ui/sonner";
import { supabase } from "@/integrations/supabase/client";
import { SITE_PUBLICO } from "@/integrations/supabase/central";
import { describeError } from "@/lib/supabaseError";

/**
 * Link do site do corretor (0379). O código é o `slug` do perfil, que nasce
 * sozinho a partir do nome e não muda: o contato que chegar por este link vai
 * direto para o corretor, sem roleta e sem cronômetro.
 */
export function linkDoCorretor(slug: string) {
  return `${SITE_PUBLICO}/?corretor=${encodeURIComponent(slug)}`;
}

async function meuSlug(userId: string): Promise<string | null> {
  const { data, error } = await supabase.from("profiles").select("slug").eq("id", userId).maybeSingle();
  if (error) throw error;
  return data?.slug ?? null;
}

export function SeuLinkDoSite({ userId }: { userId: string }) {
  const [copiado, setCopiado] = useState(false);
  const slug = useQuery({ queryKey: ["central", "meu-link", userId], queryFn: () => meuSlug(userId) });

  if (slug.isPending) return null;
  if (slug.isError) {
    return <p role="alert" className="text-sm text-destructive">{describeError(slug.error, "Não consegui carregar o seu link do site.")}</p>;
  }
  if (!slug.data) return null;

  const link = linkDoCorretor(slug.data);
  const mensagem = `Olá! Separei os imóveis da Faceimob para você. Veja aqui e fale comigo direto pelo site: ${link}`;

  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopiado(true);
      toast.success("Link copiado", { description: "Cole na conversa com o seu cliente." });
      setTimeout(() => setCopiado(false), 2500);
    } catch {
      toast.error("Não deu para copiar", { description: "Selecione o link e copie manualmente." });
    }
  };

  return (
    <Card data-cartao className="flex flex-col gap-4 border-highlight/40 p-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 items-start gap-3">
        <span className="icone-relevo icone-relevo-sm icone-dourado shrink-0">
          <Link2 className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0">
          <p className="font-display text-lg font-semibold">Seu link do site</p>
          <p className="text-sm text-muted-foreground">
            Mande para os seus clientes. Quem entrar em contato por ele cai direto com você, sem passar pela roleta.
          </p>
          <p className="mt-1 break-all text-sm font-medium text-gold" data-testid="link-do-corretor">{link}</p>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2">
        <Button size="sm" variant="outline" onClick={() => void copiar()}>
          {copiado ? <Check className="h-4 w-4" aria-hidden /> : <Copy className="h-4 w-4" aria-hidden />}
          {copiado ? "Copiado" : "Copiar link"}
        </Button>
        <Button size="sm" variant="whatsapp" asChild>
          <a href={`https://wa.me/?text=${encodeURIComponent(mensagem)}`} target="_blank" rel="noopener noreferrer">
            <WhatsAppIcon className="h-4 w-4 fill-[#052e16]" /> Enviar no WhatsApp
          </a>
        </Button>
      </div>
    </Card>
  );
}
