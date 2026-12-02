import { describe, expect, it } from "vitest";
import type { LinhaDoPainel } from "./gestaoDeAnuncios";
import { simularVerba, verbaDoDegrau } from "./simuladorDeVerba";

/** Linha ativa de CBO com a verba e o CPL do período (null = sem lead). */
const linha = (id: string, verba: number, cpl: number | null, extra: Partial<LinhaDoPainel> = {}): LinhaDoPainel => ({
  id, externalId: `ext-${id}`, name: id, status: "ACTIVE", dailyBudget: verba, metaAccountId: "acc",
  metaChannel: "formulario", metaBudgetLevel: "campaign", ativa: true, canal: "formulario",
  investido: cpl === null ? 50 : cpl * 10, resultados: cpl === null ? 0 : 10, custoPorResultado: cpl, ctr: null,
  alerta: cpl === null ? "sem_lead" : "ok", ...extra,
});

const porId = (s: ReturnType<typeof simularVerba>) => Object.fromEntries(s.ajustes.map((a) => [a.id, a.para]));

describe("simulador de verba diária", () => {
  it("nenhuma campanha muda mais de 29%, nem para cima nem para baixo", () => {
    const linhas = [linha("a", 100, 5), linha("b", 100, 10), linha("c", 100, 30), linha("d", 37.33, null)];
    for (const alvo of [0, 150, 300, 337, 1000]) {
      for (const estrategia of ["mais_leads", "proporcional"] as const) {
        for (const a of simularVerba(linhas, alvo, estrategia).ajustes) {
          expect(Math.abs(a.variacao)).toBeLessThanOrEqual(0.29);
        }
      }
    }
  });

  it("mais leads: sobe primeiro o menor CPL e não dá verba a quem não gerou lead", () => {
    const s = simularVerba([linha("barata", 100, 5), linha("media", 100, 10), linha("semLead", 100, null)], 330, "mais_leads");
    // +30: a barata sobe os 29% dela e a média completa com 1; a sem lead fica.
    expect(porId(s)).toEqual({ barata: 129, media: 101 });
    expect(s.totalNovo).toBe(330);
    expect(s.leadsNovos ?? 0).toBeGreaterThan(s.leadsAtuais ?? 0);
  });

  it("mesmo total: tira de quem está acima do CPL médio e dá a quem está abaixo", () => {
    expect(porId(simularVerba([linha("boa", 100, 5), linha("semLead", 100, null)], 200, "mais_leads")))
      .toEqual({ boa: 129, semLead: 71 });
    const s = simularVerba([linha("boa", 100, 5), linha("ruim", 100, 20)], 200, "mais_leads");
    expect(porId(s)).toEqual({ boa: 129, ruim: 71 });
    expect(s.totalNovo).toBe(200);
    expect(s.cplNovo ?? 0).toBeLessThan(s.cplAtual ?? 0);
    // Corte antes da subida: a conta nunca passa do alvo no meio da execução.
    expect(s.ajustes.map((a) => a.id)).toEqual(["ruim", "boa"]);
  });

  it("campanha que ainda não gastou não é punida na realocação", () => {
    const s = simularVerba([linha("boa", 100, 5), linha("nova", 100, null, { investido: 0, alerta: "ok" })], 200, "mais_leads");
    expect(s.ajustes).toEqual([]);
  });

  it("alvo acima do teto: chega até onde dá hoje e informa o teto", () => {
    const s = simularVerba([linha("a", 100, 5), linha("b", 50, 8)], 1000, "mais_leads");
    expect(s.totalNovo).toBe(193.5);
    expect(s.teto).toBe(193.5);
    expect(s.piso).toBe(106.5);
  });

  it("proporcional: todas no mesmo percentual, presas aos 29%", () => {
    expect(porId(simularVerba([linha("a", 100, 5), linha("b", 50, 20)], 165, "proporcional"))).toEqual({ a: 110, b: 55 });
    expect(porId(simularVerba([linha("a", 100, 5), linha("b", 50, 20)], 1000, "proporcional"))).toEqual({ a: 129, b: 64.5 });
  });

  it("fora do simulador: pausada não conta; verba total e nível não sincronizado ficam de fora", () => {
    const s = simularVerba([
      linha("ok", 100, 5),
      linha("pausada", 100, 5, { ativa: false }),
      linha("total", 100, 5, { metaBudgetLevel: "lifetime" }),
      linha("semNivel", 100, 5, { metaBudgetLevel: null }),
    ], 120, "mais_leads");
    expect(s.campanhas).toBe(1);
    expect(s.foraDoSimulador).toBe(2);
    expect(porId(s)).toEqual({ ok: 120 });
  });

  it("verba quebrada não escapa dos 29% no arredondamento", () => {
    const s = simularVerba([linha("x", 33.33, 5)], 1000, "mais_leads");
    expect(s.ajustes[0].para).toBe(42.99);
  });

  it("degrau de ±29% dos botões nunca passa do limite", () => {
    expect(verbaDoDegrau(50, 1)).toBe(64.5);
    expect(verbaDoDegrau(50, -1)).toBe(35.5);
    expect(verbaDoDegrau(33.33, 1)).toBe(42.99);
    expect(verbaDoDegrau(33.33, -1)).toBe(23.67);
  });

  it("reduzir pausando: pausa as ineficientes e reparte o alvo pelo menor CPL", () => {
    const linhas = [
      linha("barata", 100, 5), linha("media", 100, 10), linha("cara", 100, 15),
      linha("semLead", 100, null), linha("acimaDoLimite", 100, 30, { alerta: "cpl_alto" }),
    ];
    const s = simularVerba(linhas, 250, "reduzir_pausando");
    // 250: a barata sobe a 129, a média fica com 121 (resta 0, abaixo do mínimo de 71 da cara).
    expect(porId(s)).toEqual({ barata: 129, media: 121, cara: 0, semLead: 0, acimaDoLimite: 0 });
    expect(s.ajustes.filter((a) => a.pausar).map((a) => a.id).sort()).toEqual(["acimaDoLimite", "cara", "semLead"]);
    expect(s.totalNovo).toBeLessThanOrEqual(250);
    // Quem continua nunca muda mais de 29%.
    for (const a of s.ajustes.filter((x) => !x.pausar)) expect(Math.abs(a.variacao)).toBeLessThanOrEqual(0.29);
    expect(s.leadsNovos ?? 0).toBeGreaterThan(simularVerba(linhas, 250, "proporcional").leadsNovos ?? 0);
  });

  it("reduzir pausando: a cara desce até -29% quando o alvo ainda a comporta", () => {
    const s = simularVerba([linha("barata", 100, 5), linha("cara", 100, 15)], 205, "reduzir_pausando");
    expect(porId(s)).toEqual({ barata: 129, cara: 76 });
  });
});
