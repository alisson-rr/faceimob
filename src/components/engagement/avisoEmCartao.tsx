import { useEffect, type ReactNode } from "react";
import { toast } from "@/components/ui/sonner";

/**
 * Avisos em cartão próprio (lead na fila, documentação).
 *
 * 10/12/2026: saía "um card dentro do outro" — o `toast.custom` herdava a
 * moldura do Toaster (fundo, faixa, anel, padding e o X do sonner). Aqui o
 * aviso vem sem moldura e sem o X do sonner (o cartão tem o dele), e enquanto
 * houver algum aberto o fundo da tela fica desfocado (`body.avisos-abertos`,
 * em `index.css`), até o último fechar.
 */
const SEM_MOLDURA =
  "!bg-none !bg-transparent !ring-0 !shadow-none !border-0 !p-0 !pl-0 !pr-0 !py-0 before:!hidden !overflow-visible";

let abertos = 0;

function FundoDesfocado({ children }: { children: ReactNode }) {
  useEffect(() => {
    abertos += 1;
    document.body.classList.add("avisos-abertos");
    return () => {
      abertos = Math.max(0, abertos - 1);
      if (abertos === 0) document.body.classList.remove("avisos-abertos");
    };
  }, []);
  return <>{children}</>;
}

/** Mostra `render(fechar)` como aviso sem moldura, com o fundo desfocado. */
export function avisoEmCartao(render: (fechar: () => void) => ReactNode, duration: number) {
  return toast.custom(
    (id) => <FundoDesfocado>{render(() => toast.dismiss(id))}</FundoDesfocado>,
    { duration, unstyled: true, closeButton: false, classNames: { toast: SEM_MOLDURA } },
  );
}
