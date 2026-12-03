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
 * Pódio do Game em degraus (modelo A, 03/12/2026): 2º-1º-3º na tela, 1º-2º-3º
 * no DOM. O que este arquivo trava é a parte que quebra em silêncio: a ordem
 * visual e a do DOM, o metal de cada degrau e a colocação congelada que não
 * pode ganhar ouro.
 */
describe("PodiumCards", () => {
  it("ouro fica no MEIO na tela e em PRIMEIRO no DOM", async () => {
    const { container, unmount } = await render(TRIO);
    const cartoes = Array.from(container.querySelectorAll("li"));

    expect(cartoes.map((li) => li.textContent)).toEqual([
      expect.stringContaining("Kayteane Botelho Araujo"),
      expect.stringContaining("Junior Moraes"),
      expect.stringContaining("Marcelo Vergara"),
    ]);
    expect(cartoes[0].className).toContain("order-2");
    expect(cartoes[1].className).toContain("order-1");
    expect(cartoes[2].className).toContain("order-3");

    await unmount();
  });

  it("degraus de ouro, prata e bronze, o do 1º mais alto", async () => {
    const { container, unmount } = await render(TRIO);
    const degraus = Array.from(container.querySelectorAll("li > div"));
    ["podio-ouro", "podio-prata", "podio-bronze"].forEach((metal, index) => {
      expect(degraus[index].className).toContain("podio-metal");
      expect(degraus[index].className).toContain(metal);
    });
    expect(degraus[0].className).toContain("h-24");
    expect(degraus[1].className).not.toContain("h-24");

    await unmount();
  });

  it("a colocação aparece escrita para o leitor de tela, com os pontos", async () => {
    const { container, unmount } = await render(TRIO);
    const [ouro, prata] = Array.from(container.querySelectorAll("li"));

    expect(ouro.querySelector(".sr-only")?.textContent).toBe("1º lugar: ");
    expect(ouro.textContent).toContain("360 pts");
    expect(prata.querySelector(".sr-only")?.textContent).toBe("2º lugar: ");

    await unmount();
  });

  it("colocação congelada fora do pódio volta ao neutro, sem coroa", async () => {
    // Temporada fechada vista por corretor: o primeiro do recorte pode ser o 5º
    // da casa, e coroá-lo de ouro brigaria com a tabela ao lado.
    const { container, unmount } = await render([{ ...TRIO[0], place: 5 }]);
    const degrau = container.querySelector("li > div");

    expect(degrau?.className).toContain("bg-card");
    expect(degrau?.className).not.toContain("podio-metal");
    expect(container.querySelector("li > svg")).toBeNull();
    expect(container.querySelector(".sr-only")?.textContent).toBe("5º lugar: ");

    await unmount();
  });
});
