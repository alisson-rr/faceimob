/**
 * Card do lead aberto segura a recarga da lista (01/12/2026).
 *
 * Cada mudança em qualquer lead recarregava as listas inteiras da tela de
 * Leads; com o card aberto, num Android modesto, a tela travava a cada recarga
 * e o card ficava "estático". Enquanto houver card aberto a recarga vinda do
 * Realtime fica pendente e roda uma vez quando o último card fecha. O que a
 * própria pessoa faz no card continua recarregando na hora (não passa por aqui).
 */
let abertos = 0;
const pendentes = new Set<() => void>();

export const cardDoLead = {
  abriu() {
    abertos += 1;
  },
  fechou() {
    abertos = Math.max(0, abertos - 1);
    if (abertos > 0) return;
    const agora = [...pendentes];
    pendentes.clear();
    agora.forEach((recarregar) => recarregar());
  },
  /** Roda já, ou guarda para quando o card fechar. */
  quandoLivre(recarregar: () => void) {
    if (abertos === 0) recarregar();
    else pendentes.add(recarregar);
  },
};
