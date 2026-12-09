-- =============================================================================
-- 0378 · Mostrar no hero (09/12/2026)
--
-- O Dough escolhe quais imóveis aparecem nos slides do hero do site e em que
-- ordem: a chave "Mostrar no hero" e a "Ordem no hero" no cadastro do imóvel.
-- O site mostra os ativos marcados, com foto de capa, pela ordem. Sem nenhum
-- marcado, segue a regra de antes (os 8 em destaque mais novos).
--
-- Só acrescenta: duas colunas (falso e vazio por padrão) e um índice; nada
-- apagado. Pode rodar mais de uma vez.
-- =============================================================================

alter table site.properties
  add column if not exists mostrar_no_hero boolean not null default false,
  add column if not exists ordem_hero integer
    check (ordem_hero is null or ordem_hero between 1 and 99);

create index if not exists properties_hero_idx
  on site.properties (ordem_hero)
  where mostrar_no_hero;

comment on column site.properties.mostrar_no_hero is
  'Aparece nos slides do hero do site (0378). Precisa estar ativo e ter foto de capa.';
comment on column site.properties.ordem_hero is
  'Posição no hero, de 1 a 99 (0378). Vazio vai para o fim.';

notify pgrst, 'reload schema';
