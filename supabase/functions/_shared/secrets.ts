import { createClient, type SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2";

/**
 * Leitura de credencial de integração, com o cofre na frente e `Deno.env` atrás.
 *
 * O cofre (`private.integration_credentials`) existia desde a 0011 e ninguém
 * escrevia nem lia dele: as functions liam `Deno.env` e não havia tela para
 * gravar. Construir só a tela não entregaria o requisito — o admin trocaria a
 * chave e a function continuaria usando a variável de ambiente antiga.
 *
 * O fallback para `Deno.env` é deliberado e temporário: enquanto o admin não
 * cadastrar a chave pela tela, a function segue funcionando com o secret já
 * configurado. Quando o cofre estiver preenchido, o `Deno.env` pode sair.
 *
 * `private` não é exposto pelo PostgREST, então `get_integration_secret` só é
 * alcançável com a service role — o browser não chega nela nem por engano.
 */

/** Pares (provider, label) que o sistema conhece. O mesmo catálogo aparece em
 *  `src/lib/integrationCatalog.ts` para a tela de administração; mudou aqui,
 *  muda lá. Cada par é lido por uma function específica, então a lista vive
 *  junto do código que a usa — tabela no banco para isso seria cerimônia. */
export const SECRET_SLOTS = {
  OPENAI_API_KEY: { provider: "openai", label: "api_key" },
  META_PAGE_ACCESS_TOKEN: { provider: "meta", label: "page_access_token" },
  // Várias Páginas podem publicar formulários no mesmo app. O valor é um
  // JSON com os tokens separados por page_id; o slot singular acima continua
  // aceito para instalações antigas e como retaguarda durante a migração.
  META_PAGE_ACCESS_TOKENS_JSON: { provider: "meta", label: "page_access_tokens" },
  META_WEBHOOK_VERIFY_TOKEN: { provider: "meta", label: "webhook_verify_token" },
  META_APP_SECRET: { provider: "meta", label: "app_secret" },
  META_WHATSAPP_ACCESS_TOKEN: { provider: "meta", label: "whatsapp_access_token" },
  META_WHATSAPP_PHONE_NUMBER_ID: { provider: "meta", label: "whatsapp_phone_number_id" },
  // Nome do template aprovado que o `notify-dispatch` usa para o aviso de lead
  // perdido por prazo. OPCIONAL por desenho: sem ele o worker manda texto
  // livre, que funciona dentro da janela de 24 h e no ambiente de teste da
  // Meta. Com a operação real ele é obrigatório — o destinatário é o próprio
  // corretor, que nunca escreveu para o número da empresa, então a janela nunca
  // está aberta e a Meta recusa texto livre com o código 131047.
  META_WHATSAPP_NOTIFY_TEMPLATE: { provider: "meta", label: "whatsapp_notify_template" },
  // Token de usuário de sistema da Marketing API (ads_read + ads_management),
  // lido por `metaAds.ts`. Não é o token da página: aquele só completa o lead do
  // Lead Ads; este lê gasto e resultados das contas e pausa ou muda verba.
  META_MARKETING_ACCESS_TOKEN: { provider: "meta", label: "marketing_access_token" },
  // API de Conversões para CRM (0288, `meta-crm-events`): o token gerado no
  // próprio conjunto de dados e o id dele (o "Pixel Site Faceimob").
  META_CAPI_ACCESS_TOKEN: { provider: "meta", label: "capi_access_token" },
  META_CAPI_DATASET_ID: { provider: "meta", label: "capi_dataset_id" },
  // 0322: id da conta do WhatsApp Business, para o LeadConfirmado do
  // clique-para-WhatsApp (`action_source: business_messaging`). Opcional.
  META_WHATSAPP_BUSINESS_ACCOUNT_ID: { provider: "meta", label: "whatsapp_business_account_id" },
  META_CAPI_QUALIDADE: { provider: "meta", label: "capi_qualidade" },
  VOICE_AI_WEBHOOK_SECRET: { provider: "voice_ai", label: "webhook_secret" },
  // Token só da ponte do relatório do Telegram (`relatorio-qualidade-campanhas`):
  // dá acesso de LEITURA às contagens por campanha, nunca à service role.
  RELATORIO_API_TOKEN: { provider: "relatorio", label: "api_token" },
  BREVO_API_KEY: { provider: "brevo", label: "api_key" },
  BREVO_SENDER_EMAIL: { provider: "brevo", label: "sender_email" },
  // Não é credencial de terceiro: é a chave que o pg_cron manda no header ao
  // chamar os workers (migrations 0018/0020). `requireServiceRole` compara o
  // Bearer recebido com ESTE valor, então precisa ler do mesmo lugar de onde a
  // migration lê — cofre à frente, `Deno.env` atrás. O par já estava no catálogo
  // da tela de Integrações desde a 0018.
  SUPABASE_SERVICE_ROLE_KEY: { provider: "supabase", label: "service_role_key" },
  // Par VAPID do push do navegador (`push-dispatch`, migration 0143), em
  // base64url sem padding: pública = ponto P-256 não comprimido (65 bytes),
  // privada = escalar d (32 bytes). A pública também é lida pelo banco em
  // `get_push_public_key()` para o navegador assinar — por isso ela precisa
  // estar no COFRE: o fallback do `Deno.env` não chega à tela.
  WEBPUSH_VAPID_PUBLIC_KEY: { provider: "webpush", label: "vapid_public_key" },
  WEBPUSH_VAPID_PRIVATE_KEY: { provider: "webpush", label: "vapid_private_key" },
  WEBPUSH_VAPID_SUBJECT: { provider: "webpush", label: "vapid_subject" },
  // Migração do site (docs/migracao-site.md): endereço da rota de exportação
  // do site no Lovable e o token combinado com ela. Some depois da virada.
  SITE_MIGRACAO_URL: { provider: "site", label: "migracao_url" },
  SITE_MIGRACAO_TOKEN: { provider: "site", label: "migracao_token" },
} as const;

export type SecretName = keyof typeof SECRET_SLOTS;

/** Cliente com service role. A leitura passa por `public.get_integration_secret`
 *  (migration 0016), que só responde a service_role: o schema `private` não é
 *  exposto pelo PostgREST, então nem esta function o alcançaria diretamente. */
function adminClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

/** Só valor encontrado entra aqui — ver o comentário de `getSecret`. */
const cache = new Map<SecretName, string>();

/**
 * Devolve o segredo, ou `null` se não houver nem no cofre nem no ambiente.
 *
 * Cache por instância da function: uma invocação típica lê a mesma chave mais
 * de uma vez e o cofre não muda no meio de uma requisição. Instância nova (ou
 * redeploy) relê — trocar a chave pela tela não exige redeploy, mas pode levar
 * alguns minutos para todas as instâncias quentes pegarem o valor novo.
 *
 * A AUSÊNCIA NÃO É CACHEADA, de propósito. O cache guardava `null` também, e
 * com o cron da 0065 chamando `notify-dispatch` a cada minuto a instância fica
 * quente indefinidamente: uma vez lido "sem credencial", a function continuaria
 * devolvendo 503 mesmo depois de o admin cadastrar a chave em Integrações — e é
 * exatamente isso que docs/integracoes/whatsapp-cloud-api.md promete que não
 * acontece ("para ligar, nada precisa ser feito no console do banco"). Uma
 * leitura a mais por minuto no cofre é irrelevante perto de a fila ficar parada
 * com a chave já cadastrada.
 */
export async function getSecret(name: SecretName): Promise<string | null> {
  const cached = cache.get(name);
  if (cached) return cached;

  const slot = SECRET_SLOTS[name];
  let value: string | null = null;

  try {
    const { data, error } = await adminClient().rpc("get_integration_secret", {
      p_provider: slot.provider,
      p_label: slot.label,
    });
    if (error) throw error;
    if (typeof data === "string" && data.length > 0) value = data;
  } catch (error) {
    // Cofre indisponível não pode derrubar a function: cai para o ambiente.
    // Nunca logar o valor — só o nome do slot.
    console.error(`getSecret(${name}): cofre indisponível, usando Deno.env`, error);
  }

  if (!value) value = Deno.env.get(name) || null;

  if (value) cache.set(name, value);
  return value;
}

/** Igual a `getSecret`, mas falha alto quando a credencial não existe em lugar
 *  nenhum — melhor um 500 explícito do que uma chamada à API externa sem token,
 *  que volta como erro genérico de terceiro. */
export async function requireSecret(name: SecretName): Promise<string> {
  const value = await getSecret(name);
  if (!value) {
    throw new Error(
      `Credencial ausente: ${name}. Cadastre em Integrações ou defina o secret da function.`,
    );
  }
  return value;
}
