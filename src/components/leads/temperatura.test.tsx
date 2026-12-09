import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

/**
 * "Como está esse lead?" (0377). O que se trava aqui:
 *   · cada um dos três botões grava a SUA temperatura, com um clique;
 *   · "Ainda não falei" adia (24 h, no banco) e não marca nada;
 *   · a entrada no CRM pergunta no máximo cinco leads seguidos.
 * A regra de não voltar o funil é do banco: `supabase/tests/99_temperatura_do_lead.sql`.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

const marcar = vi.fn(async (_id: string, t: string) => ({ temperatura: t, funnel_stage: "hot", moveu: true }));
const adiar = vi.fn(async () => undefined);
const listar = vi.fn();
vi.mock("@/integrations/supabase/temperatura", async (original) => ({
  ...(await original<Record<string, unknown>>()),
  marcarTemperatura: (...a: [string, string]) => marcar(...a),
  adiarTemperatura: () => adiar(),
  listarLeadsSemTemperatura: () => listar(),
}));
vi.mock("@/contexts/AuthContext", () => ({ useAuth: () => ({ user: { id: "corretor-1" } }) }));
vi.mock("@/components/ui/sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

const { TemperaturaPopup } = await import("./Temperatura");
const { TemperaturaNaEntrada } = await import("./TemperaturaNaEntrada");
const { filaDaEntrada, passaTemperatura } = await import("@/integrations/supabase/temperatura");

let root: Root;
let host: HTMLDivElement;

const montar = async (ui: React.ReactNode) => {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>); });
};
const botao = (texto: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent?.includes(texto)) as HTMLButtonElement | undefined;
const clicar = async (texto: string) => {
  const b = botao(texto);
  expect(b, `botão "${texto}"`).toBeTruthy();
  await act(async () => { b!.click(); });
};

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  marcar.mockClear();
  adiar.mockClear();
  listar.mockReset();
  sessionStorage.clear();
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("popup Como está esse lead?", () => {
  it.each([["Quente", "quente"], ["Morno", "morno"], ["Frio", "frio"]])("%s grava %s com um clique e fecha", async (rotulo, valor) => {
    const resolvido = vi.fn();
    await montar(<TemperaturaPopup lead={{ id: "lead-1", nome: "Daiana" }} onResolvido={resolvido} />);
    expect(document.body.textContent).toContain("Como está esse lead?");
    await clicar(rotulo);
    expect(marcar).toHaveBeenCalledWith("lead-1", valor);
    expect(adiar).not.toHaveBeenCalled();
    expect(resolvido).toHaveBeenCalled();
  });

  it('"Ainda não falei" adia e não marca temperatura', async () => {
    const resolvido = vi.fn();
    await montar(<TemperaturaPopup lead={{ id: "lead-1", nome: "Daiana" }} onResolvido={resolvido} />);
    await clicar("Ainda não falei");
    expect(adiar).toHaveBeenCalledTimes(1);
    expect(marcar).not.toHaveBeenCalled();
    expect(resolvido).toHaveBeenCalled();
  });
});

describe("entrada no CRM", () => {
  it("a fila corta em cinco", () => {
    expect(filaDaEntrada([1, 2, 3, 4, 5, 6, 7, 8])).toEqual([1, 2, 3, 4, 5]);
    expect(filaDaEntrada([1, 2])).toEqual([1, 2]);
  });

  it("pergunta um lead por vez e para no quinto, mesmo com oito pendentes", async () => {
    vi.useFakeTimers();
    listar.mockResolvedValue(Array.from({ length: 8 }, (_, i) => ({
      id: `lead-${i + 1}`, full_name: `Lead ${i + 1}`, funnel_stage: "first_contact", na_etapa_desde: "2026-12-09T10:00:00Z",
    })));
    await montar(<TemperaturaNaEntrada />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });

    const vistos: string[] = [];
    for (let i = 0; i < 8; i++) {
      const titulo = document.body.textContent ?? "";
      const nome = titulo.match(/Lead \d+/)?.[0];
      if (!nome || !botao("Frio")) break;
      vistos.push(nome);
      await clicar("Frio");
    }
    expect(vistos).toEqual(["Lead 1", "Lead 2", "Lead 3", "Lead 4", "Lead 5"]);
    expect(marcar).toHaveBeenCalledTimes(5);
  });

  it("não repete a rodada na mesma sessão", async () => {
    vi.useFakeTimers();
    sessionStorage.setItem("faceimob-temperatura-entrada:corretor-1", "1");
    listar.mockResolvedValue([{ id: "x", full_name: "X", funnel_stage: "first_contact", na_etapa_desde: "" }]);
    await montar(<TemperaturaNaEntrada />);
    await act(async () => { await vi.advanceTimersByTimeAsync(1600); });
    expect(listar).not.toHaveBeenCalled();
    expect(document.body.textContent).not.toContain("Como está esse lead?");
  });
});

describe("filtro por temperatura", () => {
  it("todas, sem temperatura e cada uma", () => {
    expect(passaTemperatura({ temperatura: null }, "todas")).toBe(true);
    expect(passaTemperatura({ temperatura: null }, "sem")).toBe(true);
    expect(passaTemperatura({ temperatura: "quente" }, "sem")).toBe(false);
    expect(passaTemperatura({ temperatura: "quente" }, "quente")).toBe(true);
    expect(passaTemperatura({ temperatura: "frio" }, "quente")).toBe(false);
  });
});
