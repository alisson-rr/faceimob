import { describe, expect, it } from "vitest";
import { nomeDoAviso, selosDoAviso } from "./AvisoLeadNaFila";

describe("aviso de lead na fila (admin)", () => {
  it("tira o 'Novo lead:' do título e deixa só o nome", () => {
    expect(nomeDoAviso("Novo lead: Silvia Machado Bm")).toBe("Silvia Machado Bm");
    expect(nomeDoAviso("Lead sem padrão")).toBe("Lead sem padrão");
  });
  it("quebra o corpo do banco (0176) em selos", () => {
    expect(selosDoAviso("meta · 🔥 ZN | FEIRÃO ZN · está na fila da roleta"))
      .toEqual(["meta", "🔥 ZN | FEIRÃO ZN", "está na fila da roleta"]);
    expect(selosDoAviso(undefined)).toEqual([]);
  });
});
