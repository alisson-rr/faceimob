import { describe, expect, it, vi } from "vitest";

vi.mock("@/integrations/supabase/client", () => ({ supabase: {} }));

import { linkDoCorretor } from "./SeuLinkDoSite";

describe("linkDoCorretor", () => {
  it("monta o link do site com o código do corretor que o banco reconhece (0379)", () => {
    // O gatilho do banco lê `?corretor=` com letras, números e hífen.
    expect(linkDoCorretor("marcio-guedes")).toBe("https://faceimob.com.br/?corretor=marcio-guedes");
    expect(linkDoCorretor("marcio-guedes")).toMatch(/[?&]corretor=[A-Za-z0-9-]{1,80}$/);
  });
});
