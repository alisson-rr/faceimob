import { describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { PodiumCards, type PodiumEntry } from "./PodiumCards";

// Sem @testing-library no projeto, o render é o do react-dom mesmo; a flag é o
// que faz `act` aceitar o jsdom como ambiente de teste.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const TRIO: PodiumEntry[] = [
  { id: "a", name: "Kayteane Botelho Araujo", points: 360 },
  { id: "b", name: "Junior Moraes", points: 268 },
  { id: "c", name: "Marcelo Vergara", points: 255 },
];

async function render(entries: PodiumEntry[]) {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  await act(async () => {
    root.render(<PodiumCards entries={entries} />);
  });
  return { container, unmount: () => act(async () => root.unmount()) };
}

/**
 * Pódio do Game no modelo C (03/12/2026): líder em destaque e 2º e 3º lado a
 * lado. O que este arquivo trava é a parte que quebra em silêncio: a ordem do
 * DOM (leitor de tela ouve 1º, 2º, 3º), o metal de cada colocação e a
 * colocação congelada que não pode ganhar ouro.
 */
describe("PodiumCards", () => {
  it("o líder vem primeiro no DOM e ocupa a linha inteira", async () => {
    const { container, unmount } = await render(TRIO);
    const cartoes = Array.from(container.querySelectorAll("li"));

    expect(cartoes.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Kayteane Botelho Araujo"),
      expect.stringContaining("Junior Moraes"),
      expect.stringContaining("Marcelo Vergara"),
    ]);
    expect(cartoes[0].className).toContain("col-span-2");
    expect(cartoes[1].className).not.toContain("col-span-2");
    expect(cartoes[0].textContent).toContain("Líder do mês");

    await unmount();
  });

  it("pinta ouro, prata e bronze", async () => {
    const { container, unmount } = await render(TRIO);
    const cartoes = Array.from(container.querySelectorAll("li > div"));
    ["podio-ouro", "podio-prata", "podio-bronze"].forEach((metal, index) => {
      expect(cartoes[index].className).toContain("podio-metal");
      expect(cartoes[index].className).toContain(metal);
    });

    await unmount();
  });

  it("a colocação aparece escrita para o leitor de tela, com os pontos", async () => {
    const { container, unmount } = await render(TRIO);
    const [ouro, prata] = Array.from(container.querySelectorAll("li"));

    expect(ouro.querySelector(".sr-only")?.textContent).toBe("1º lugar: ");
    expect(ouro.textContent).toContain("360");
    expect(prata.querySelector(".sr-only")?.textContent).toBe("2º lugar: ");
    expect(prata.textContent).toContain("268 pts");

    await unmount();
  });

  it("colocação congelada fora do pódio volta ao neutro, sem coroa", async () => {
    // Temporada fechada vista por corretor: o primeiro do recorte pode ser o 5º
    // da casa, e coroá-lo de ouro brigaria com a tabela ao lado.
    const { container, unmount } = await render([{ ...TRIO[0], place: 5 }]);
    const cartao = container.querySelector("li > div");

    expect(cartao?.className).toContain("bg-card");
    expect(cartao?.className).not.toContain("podio-metal");
    expect(container.textContent).not.toContain("Líder do mês");
    expect(container.querySelector(".sr-only")?.textContent).toBe("5º lugar: ");

    await unmount();
  });
});
