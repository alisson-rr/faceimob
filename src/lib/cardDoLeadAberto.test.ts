import { describe, expect, it, vi } from "vitest";
import { cardDoLead } from "./cardDoLeadAberto";

describe("cardDoLead", () => {
  it("recarrega na hora sem card aberto", () => {
    const recarregar = vi.fn();
    cardDoLead.quandoLivre(recarregar);
    expect(recarregar).toHaveBeenCalledTimes(1);
  });

  it("com card aberto, guarda e recarrega uma vez só ao fechar o último", () => {
    const recarregar = vi.fn();
    cardDoLead.abriu();
    cardDoLead.abriu();
    cardDoLead.quandoLivre(recarregar);
    cardDoLead.quandoLivre(recarregar);
    expect(recarregar).not.toHaveBeenCalled();
    cardDoLead.fechou();
    expect(recarregar).not.toHaveBeenCalled();
    cardDoLead.fechou();
    expect(recarregar).toHaveBeenCalledTimes(1);
  });
});
