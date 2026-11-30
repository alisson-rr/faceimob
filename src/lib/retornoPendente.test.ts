import { beforeEach, describe, expect, it } from "vitest";
import { lerRetornoPendente, limparRetornoPendente, marcarRetornoPendente } from "./retornoPendente";

describe("retornoPendente", () => {
  beforeEach(() => limparRetornoPendente());

  it("guarda o lead até marcar ou dispensar", () => {
    marcarRetornoPendente("lead-1", "eu", 1_000);
    expect(lerRetornoPendente("eu", 2_000)).toEqual({ leadId: "lead-1", donoId: "eu", em: 1_000 });
    limparRetornoPendente();
    expect(lerRetornoPendente("eu", 2_000)).toBeNull();
  });

  it("não mostra a pendência de outra conta", () => {
    marcarRetornoPendente("lead-1", "outra", 1_000);
    expect(lerRetornoPendente("eu", 2_000)).toBeNull();
  });

  it("descarta depois de 12 horas", () => {
    marcarRetornoPendente("lead-1", "eu", 0);
    expect(lerRetornoPendente("eu", 13 * 60 * 60 * 1000)).toBeNull();
    expect(lerRetornoPendente("eu", 0)).toBeNull();
  });
});
