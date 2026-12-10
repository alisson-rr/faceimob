import { describe, expect, it } from "vitest";
import { KINDS_DE_DOCUMENTO, linhasDoCorpo, partesDoTitulo } from "./AvisoDocumento";

describe("aviso de documentação enviada", () => {
  it("separa o evento do cliente no título do banco", () => {
    expect(partesDoTitulo("Análise enviada para conferência: YASMIN GABRIELA"))
      .toEqual({ evento: "Análise enviada para conferência", cliente: "YASMIN GABRIELA" });
    expect(partesDoTitulo("Sem cliente")).toEqual({ evento: "Sem cliente", cliente: "" });
  });
  it("quebra o corpo em linhas", () => {
    expect(linhasDoCorpo("Corretor Tabhata · Status INCOMPLETO: FAVOR ANALISAR"))
      .toEqual(["Corretor Tabhata", "Status INCOMPLETO: FAVOR ANALISAR"]);
  });
  it("vale para conferência e esteira, não para aprovado ou devolvido", () => {
    expect(KINDS_DE_DOCUMENTO.has("document_review_requested")).toBe(true);
    expect(KINDS_DE_DOCUMENTO.has("cca_pending")).toBe(true);
    expect(KINDS_DE_DOCUMENTO.has("document_review_approved")).toBe(false);
  });
});
