import { describe, expect, it } from "vitest";
import { moverNaLista, ordenarPelaLista } from "./ordemDoMenu";

const itens = [{ url: "/a" }, { url: "/b" }, { url: "/c" }, { url: "/d" }];

describe("ordem do menu", () => {
  it("segue a lista salva e põe o que falta no fim, na ordem do código", () => {
    expect(ordenarPelaLista(itens, ["/c", "/a"]).map((i) => i.url)).toEqual(["/c", "/a", "/b", "/d"]);
  });

  it("lista vazia ou com rota que não existe mais não muda nada", () => {
    expect(ordenarPelaLista(itens, []).map((i) => i.url)).toEqual(["/a", "/b", "/c", "/d"]);
    expect(ordenarPelaLista(itens, ["/x", "/b"]).map((i) => i.url)).toEqual(["/b", "/a", "/c", "/d"]);
  });

  it("move uma casa e não passa das pontas", () => {
    expect(moverNaLista(["/a", "/b", "/c"], "/b", -1)).toEqual(["/b", "/a", "/c"]);
    expect(moverNaLista(["/a", "/b", "/c"], "/c", 1)).toEqual(["/a", "/b", "/c"]);
  });
});
