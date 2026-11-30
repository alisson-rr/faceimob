/**
 * Retorno a marcar depois de um contato (30/11/2026).
 *
 * Ao mandar WhatsApp ou ligar, a ficha do lead pede a data do próximo retorno.
 * No celular o WhatsApp abre por cima e o navegador pode descartar a página do
 * CRM: na volta a tela recarrega e o pedido some — o lead fica sem data. A
 * pendência mora no `localStorage` até a pessoa marcar ou dispensar.
 */
const CHAVE = "faceimob:retorno-pendente";
const VALIDADE_MS = 12 * 60 * 60 * 1000;

export type RetornoPendente = { leadId: string; donoId: string; em: number };

export function marcarRetornoPendente(leadId: string, donoId: string, agora = Date.now()) {
  try {
    localStorage.setItem(CHAVE, JSON.stringify({ leadId, donoId, em: agora } satisfies RetornoPendente));
  } catch { /* storage bloqueado: fica só o pedido da própria ficha */ }
}

export function limparRetornoPendente() {
  try { localStorage.removeItem(CHAVE); } catch { /* storage bloqueado */ }
}

/** Pendência da pessoa logada, se ainda vale; descarta a vencida ou de outra conta. */
export function lerRetornoPendente(donoId: string, agora = Date.now()): RetornoPendente | null {
  try {
    const bruto = localStorage.getItem(CHAVE);
    if (!bruto) return null;
    const p = JSON.parse(bruto) as Partial<RetornoPendente>;
    if (typeof p.leadId !== "string" || typeof p.donoId !== "string" || typeof p.em !== "number") {
      limparRetornoPendente();
      return null;
    }
    if (agora - p.em > VALIDADE_MS) {
      limparRetornoPendente();
      return null;
    }
    return p.donoId === donoId ? { leadId: p.leadId, donoId: p.donoId, em: p.em } : null;
  } catch {
    return null;
  }
}

/**
 * Quantas fichas estão mostrando o pedido agora. Com a ficha aberta e o pedido
 * na tela, o aviso global não abre um segundo por cima.
 */
let naTela = 0;
export const pedidoNaTela = {
  entrou: () => { naTela += 1; },
  saiu: () => { naTela = Math.max(0, naTela - 1); },
  ativo: () => naTela > 0,
};
