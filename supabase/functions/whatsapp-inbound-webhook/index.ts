import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { getSecret } from "../_shared/secrets.ts";
import { checkMetaSignature, downloadWhatsAppMedia, normalizePhone, sendWhatsAppTextPara } from "../_shared/meta.ts";
import { META_GRAPH } from "../_shared/metaGraph.ts";
import { descreverMidia, transcreverAudio } from "../_shared/openai.ts";
import { DuplicateMessageError, runSdrAgentTurn } from "../_shared/sdrAgent.ts";
import {
  AUDIO_NAO_TRANSCRITO,
  baloesDaResposta,
  AUDIOS_POR_TELEFONE_DIA,
  corpoDaMensagem,
  decidirReentrega,
  caminhoDoAnexo,
  decidirRota,
  extrairTelefone,
  lerWebhook,
  numeroIgnorado,
  PEDIDO_DE_TELEFONE,
  pedeRelatorio,
  pedeRelatorioMensal,
  pedeRelatorioQuinzenal,
  extensaoDaMidia,
  type InboundMessage,
  inicioDoDiaEmSaoPaulo,
  type LeituraDeMidia,
  nomeDoAnexo,
  nomeDoAudio,
  passouDoTetoDeAudios,
  passouDoTetoDeMidias,
  planejar,
  RESERVA,
  RESERVA_RETOMADA,
  RESERVA_VENCE_MIN,
  TETO_IMAGEM_BYTES,
  TETO_PDF_BYTES,
} from "./parse.ts";

/**
 * Webhook de mensagens da WhatsApp Cloud API: robô de SDR, remarketing e caixa
 * de conversas. A decisão fica em `parse.ts` (pura e testada); aqui fica o que
 * toca rede e banco. Destino da mensagem, nesta ordem (F2.5):
 *
 *  1. Conversa `active` do telefone → o robô responde e, quando qualifica,
 *     `sdr_handoff` devolve o lead à roleta.
 *  2. Contato de remarketing esperando resposta → vira lead e conversa com o
 *     agente da lista, e segue como em (1).
 *  3. Conversa mais recente do telefone em outro status → a mensagem entra nela
 *     como fala do lead, sem IA (`human_turn`); a `resolved` reabre como
 *     `human`. Antes caía como `unmatched` e sumia da conversa assumida.
 *  4. Ninguém → `unmatched`. O gatilho da 0083/0120 avisa no sino todo
 *     desfecho que pede gente.
 *
 * Áudio (F1.7): só o de conversa casada é baixado e transcrito; o de número
 * desconhecido fica "[áudio]", sem download nem IA. Se não virar texto (tetos
 * de tamanho e de quantidade, Meta ou OpenAI falhando), a conversa vai para
 * humano com `audio_falhou` e o robô NUNCA responde como se tivesse entendido.
 * Imagem, vídeo e documento viram marcador, sem robô.
 *
 * Idempotência: `provider_message_id` é único em `whatsapp_inbound_messages` e
 * em `sdr_messages`. O áudio é RESERVADO no primeiro antes do download: a
 * reentrega da Meta que chega enquanto a transcrição roda não a paga de novo —
 * leva 503, para a Meta tentar de novo mais tarde (`decidirReentrega`).
 */

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const ok = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });

/** Teto por áudio: 3 MB de nota de voz (ogg/opus) passam de 20 minutos de fala. */
const TETO_AUDIO_BYTES = 3 * 1_048_576;
/**
 * A reserva do áudio (`RESERVA`) até o desfecho: o `detail` acha a que ficou
 * para trás se a function morrer no meio — a reentrega da Meta a assume depois
 * de `RESERVA_VENCE_MIN`, e a varredura do início de cada POST a fecha depois
 * de `RESERVA_PERDIDA_MIN`, os dois contados do `reserved_at`.
 */
const RESERVA_PERDIDA_MIN = 10;
const minutosAtras = (min: number) => new Date(Date.now() - min * 60_000).toISOString();

type RemarketingListConfig = { agent_id: string | null; handoff_group_id: string | null };
type ContatoRemarketing = {
  id: string;
  list_id: string;
  full_name: string | null;
  lead_id: string | null;
  remarketing_lists: RemarketingListConfig | null;
};
type InboundOutcome =
  | "sdr_turn"
  | "remarketing_lead"
  | "unmatched"
  | "agent_error"
  | "human_turn"
  | "audio_falhou"
  /** Número da casa que recebe o relatório: nem lead, nem conversa, nem IA (0303). */
  | "ignorado"
  /** 0335: sem telefone nem BSUID (ou sem id), e tipo que não é fala (reação, sistema). */
  | "descartado_sem_telefone"
  | "descartado_tipo_desconhecido"
  /** 0336: sócio ou administrador pedindo o relatório da Meta (nunca vira lead). */
  | "relatorio";
/**
 * Quem escreveu (0335): telefone e/ou BSUID. Quem tem nome de usuário pode
 * chegar só com o BSUID; o envio vai pelo `recipient`.
 */
type Contato = { phone: string | null; userId: string | null };
/** A conversa em que a mensagem entra. */
/** `robo`: conversa aberta agora já com agente de IA (anúncio com origem ligada a agente). */
type Alvo = { id: string; lead_id: string | null; robo?: boolean };
type Registro = {
  leadId?: string | null;
  conversationId?: string | null;
  detail?: string | null;
  body?: string;
  reservada?: boolean;
};

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });

  try {
    // Handshake de assinatura de webhook da Meta (mesmo token do meta-ads).
    if (req.method === "GET") {
      const url = new URL(req.url);
      const verifyToken = await getSecret("META_WEBHOOK_VERIFY_TOKEN");
      if (
        verifyToken &&
        url.searchParams.get("hub.mode") === "subscribe" &&
        url.searchParams.get("hub.verify_token") === verifyToken
      ) {
        return new Response(url.searchParams.get("hub.challenge") || "", {
          status: 200,
          headers: corsHeaders,
        });
      }
      return new Response("Forbidden", { status: 403, headers: corsHeaders });
    }

    if (req.method !== "POST") {
      return new Response("Method not allowed", { status: 405, headers: corsHeaders });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    // 0335: POST recusado também deixa rastro (sem o corpo, que não é confiável).
    const registrarRecusa = async (motivo: "assinatura_invalida" | "segredo_ausente" | "json_invalido", bytes: number) => {
      const { error } = await supabase.from("whatsapp_webhook_recusas").insert({ motivo, bytes });
      if (error) console.error("whatsapp-inbound: falha ao registrar POST recusado —", error.message);
    };

    const raw = await req.text();
    const sig = await checkMetaSignature(raw, req.headers.get("x-hub-signature-256"));
    if (sig === "invalid") {
      console.error("whatsapp-inbound: assinatura inválida — POST recusado");
      await registrarRecusa("assinatura_invalida", raw.length);
      return new Response("Invalid signature", { status: 401, headers: corsHeaders });
    }
    if (sig === "unconfigured") {
      // Antes daqui a function ACEITAVA o POST sem prova de origem quando o
      // app secret não estava cadastrado. Quem descobrisse a URL injetava
      // conversa de SDR, criava lead de remarketing e gastava token da OpenAI
      // — e o único sinal era uma linha de log.
      //
      // Recusar deixa o webhook inerte até a credencial existir, e isso é o
      // comportamento correto: sem `META_APP_SECRET` não há como registrar o
      // webhook no painel da Meta de qualquer jeito, então nada de legítimo é
      // perdido. O 401 diz o motivo em vez de falhar em silêncio.
      console.error("whatsapp-inbound: META_APP_SECRET não cadastrado — POST recusado");
      await registrarRecusa("segredo_ausente", raw.length);
      return new Response(
        JSON.stringify({
          error: "Webhook não configurado.",
          detail: "Cadastre meta/app_secret em Admin → Integrações para validar a assinatura da Meta.",
        }),
        { status: 401, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }

    let body: unknown = {};
    try {
      body = JSON.parse(raw) as unknown;
    } catch {
      console.warn("whatsapp-inbound: payload JSON inválido");
      await registrarRecusa("json_invalido", raw.length);
    }

    const { mensagens: messages, descartadas } = lerWebhook(body);
    let handled = 0;
    let registradas = 0;
    /** Algum áudio deste POST ficou sem desfecho e sem dono vivo conhecido: a Meta tem de reenviar. */
    let retentar = false;

    /**
     * Registra a mensagem recebida com o desfecho do roteamento, em TODOS os
     * caminhos: nada some com o ACK 200 — nem a mensagem de quem não é lead,
     * nem a do turno que falhou (`sdrAgent.ts` só grava depois da resposta).
     *
     * `ignoreDuplicates` sobre o único de `provider_message_id`: replay da Meta
     * não cria segunda linha nem segundo aviso (o gatilho é AFTER INSERT).
     *
     * Áudio reservado já tem a linha: o desfecho entra por UPDATE, e o gatilho
     * da 0121 avisa no sino quando ele muda. Antes era delete + insert, e na
     * janela entre os dois o aviso podia se perder. O UPDATE só fecha o que
     * ainda é reserva: a que a varredura já deu como perdida fica como está.
     */
    const registrar = async (
      msg: InboundMessage,
      contato: Contato,
      outcome: InboundOutcome,
      extra: Registro = {},
    ) => {
      const linha = {
        provider_message_id: msg.id,
        from_phone: contato.phone,
        from_user_id: contato.userId,
        body: extra.body ?? corpoDaMensagem(msg),
        lead_id: extra.leadId ?? null,
        conversation_id: extra.conversationId ?? null,
        outcome,
        detail: extra.detail ? extra.detail.slice(0, 500) : null,
        ...(msg.tipo === "texto" ? {} : { media_type: msg.tipo }),
      };
      const tabela = () => supabase.from("whatsapp_inbound_messages");

      if (extra.reservada) {
        const { data, error } = await tabela()
          .update(linha)
          .eq("provider_message_id", msg.id)
          .eq("outcome", RESERVA.outcome)
          .like("detail", `${RESERVA.detail}%`)
          .select("id");
        if (error) {
          console.error("whatsapp-inbound: falha ao fechar a reserva do áudio —", error.message);
          return;
        }
        if (data?.length) {
          registradas++;
          return;
        }
        // Nenhuma reserva aberta: o upsert abaixo só grava se a linha não existir.
      }

      const { error } = await tabela().upsert(linha, { onConflict: "provider_message_id", ignoreDuplicates: true });
      if (error) {
        console.error("whatsapp-inbound: falha ao registrar mensagem recebida —", error.message);
        return;
      }
      registradas++;
    };

    /**
     * Conversa do lead deste contato: a ativa ou, sem `soAtiva`, a mais recente
     * em qualquer status. 0335: procura primeiro pelo BSUID e depois pelo
     * telefone, e completa no lead o que faltava (o telefone que chegou depois,
     * ou o BSUID de quem já era lead pelo telefone) — sem lead duplicado.
     */
    const conversaDoContato = async (contato: Contato, soAtiva: boolean) => {
      const buscar = async (coluna: "whatsapp_user_id" | "telefone", valor: string) => {
        let consulta = supabase
          .from("sdr_conversations")
          .select("id, lead_id, status, leads!inner(phone_raw, phone, whatsapp_user_id)");
        consulta = coluna === "whatsapp_user_id"
          ? consulta.eq("leads.whatsapp_user_id", valor)
          : consulta.or(`phone_raw.eq.${valor},phone.eq.${valor}`, { foreignTable: "leads" });
        if (soAtiva) consulta = consulta.eq("status", "active");
        const { data, error } = await consulta.order("started_at", { ascending: false }).limit(1).maybeSingle();
        if (error) console.error("whatsapp-inbound: falha ao procurar a conversa —", error.message);
        return data;
      };
      const data = (contato.userId ? await buscar("whatsapp_user_id", contato.userId) : null)
        ?? (contato.phone ? await buscar("telefone", contato.phone) : null);
      if (!data) return null;
      const lead = data.leads as unknown as { phone: string | null; whatsapp_user_id: string | null } | null;
      if (data.lead_id && lead) {
        const completar: Record<string, string> = {};
        if (!lead.phone && contato.phone) Object.assign(completar, { phone: contato.phone, phone_raw: contato.phone });
        if (!lead.whatsapp_user_id && contato.userId) completar.whatsapp_user_id = contato.userId;
        if (Object.keys(completar).length) {
          const { error } = await supabase.from("leads").update(completar).eq("id", data.lead_id);
          if (error) console.error("whatsapp-inbound: falha ao completar o contato do lead —", error.message);
        }
      }
      return { id: data.id as string, lead_id: data.lead_id as string | null, status: data.status as string };
    };

    const contatoDeRemarketing = async (phone: string) => {
      const { data } = await supabase
        .from("remarketing_contacts")
        .select("id, list_id, full_name, phone, lead_id, remarketing_lists(agent_id, handoff_group_id)")
        .eq("phone", phone)
        .in("status", ["sent", "delivered"])
        .order("sent_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return (data as ContatoRemarketing | null) ?? null;
    };

    /** Contato de remarketing respondeu o template: vira lead (se ainda não é) e abre conversa com o agente da lista. */
    const abrirRemarketing = async (
      msg: InboundMessage,
      contato: Contato,
      contact: ContatoRemarketing,
    ): Promise<Alvo | null> => {
      const phone = contato.phone;
      const listConfig = contact.remarketing_lists;
      let leadId = contact.lead_id;
      if (!leadId) {
        // `status: 'queued'` sem `assigned_to` de propósito: quem acha dono
        // é o cron `faceimob-assign-queued`, que roda a cada minuto e chama
        // `assign_lead`. Distribuir daqui furaria a roleta — grupo, turno e
        // trava de atendimento saem do banco, não do webhook.
        const { data: lead, error: leadErr } = await supabase
          .from("leads")
          .insert({
            full_name: contact.full_name || "Contato de remarketing",
            phone,
            phone_raw: phone,
            whatsapp_user_id: contato.userId,
            status: "queued",
            funnel_stage: "new",
            utm_source: "remarketing",
            distribution_group_id: listConfig?.handoff_group_id ?? null,
            raw_payload: { remarketing_list_id: contact.list_id },
          })
          .select("id")
          .single();
        if (leadErr) {
          console.error("whatsapp-inbound: falha ao criar lead de remarketing —", leadErr.message);
          await registrar(msg, contato, "agent_error", {
            detail: `falha ao criar lead de remarketing: ${leadErr.message}`,
          });
          return null;
        }
        leadId = lead.id as string;
      }

      const { error: updErr } = await supabase
        .from("remarketing_contacts")
        .update({ status: "replied", replied_at: new Date().toISOString(), lead_id: leadId })
        .eq("id", contact.id);
      if (updErr) console.error("whatsapp-inbound: falha ao marcar replied —", updErr.message);

      const { data: newConv, error: convErr } = await supabase
        .from("sdr_conversations")
        .insert({ lead_id: leadId, agent_id: listConfig?.agent_id ?? null })
        .select("id")
        .single();
      if (convErr) {
        console.error("whatsapp-inbound: falha ao abrir conversa —", convErr.message);
        await registrar(msg, contato, "agent_error", {
          leadId,
          detail: `falha ao abrir conversa: ${convErr.message}`,
        });
        return null;
      }
      return { id: newConv.id as string, lead_id: leadId };
    };

    /**
     * Anúncio "clique para o WhatsApp" de número desconhecido (09/10/2026): vira
     * lead `queued` — quem acha dono é o cron da roleta (`assign_queued_leads`,
     * com a afinidade por telefone da 0251), não o webhook — e abre a conversa
     * já em `human`, sem robô: o corretor que pegar o lead vê a primeira
     * mensagem, e as próximas do mesmo telefone caem nessa conversa.
     */
    /**
     * A campanha do anúncio, na Meta. Curto de propósito (5 s): falhou ou
     * demorou, o lead segue pela origem do anúncio ou pela geral, sem se perder.
     */
    const campanhaDoAnuncio = async (adId: string): Promise<{ id: string; nome: string | null } | null> => {
      if (!/^\d{5,25}$/.test(adId)) return null;
      try {
        const token = await getSecret("META_MARKETING_ACCESS_TOKEN");
        if (!token) return null;
        const res = await fetch(`${META_GRAPH}/${adId}?fields=campaign_id,campaign%7Bname%7D`, {
          headers: { Authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(5_000),
        });
        if (!res.ok) {
          console.warn("whatsapp-inbound: Meta não devolveu a campanha do anúncio —", res.status);
          return null;
        }
        const corpo = await res.json() as { campaign_id?: unknown; campaign?: { name?: unknown } };
        const id = typeof corpo.campaign_id === "string" ? corpo.campaign_id : null;
        const nome = typeof corpo.campaign?.name === "string" ? corpo.campaign.name : null;
        return id ? { id, nome } : null;
      } catch (e) {
        console.warn("whatsapp-inbound: campanha do anúncio indisponível —", e instanceof Error ? e.message : String(e));
        return null;
      }
    };

    const abrirAnuncio = async (msg: InboundMessage, contato: Contato): Promise<Alvo | null> => {
      const anuncio = msg.anuncio;
      const phone = contato.phone;
      // Origem do ANÚNCIO (o id dele no campo form_id, aba SDR IA → Origens)
      // decide se a IA atende e qual agente; sem ela, a origem geral do
      // WhatsApp. Falha de leitura cai na origem geral: melhor a roleta do que
      // perder o lead.
      // 0257: antes do anúncio, a CAMPANHA dele (descoberta na Meta), escolhida
      // pelo nome na mesma aba. Ordem: campanha → anúncio → origem geral.
      type OrigemAnuncio = { id: string; sdr_agent_id: string | null };
      const campanha = anuncio?.adId ? await campanhaDoAnuncio(anuncio.adId) : null;
      const { data: daCampanha } = campanha
        ? await supabase.from("lead_sources").select("id, sdr_agent_id")
          .eq("campaign_external_id", campanha.id).eq("active", true).maybeSingle()
        : { data: null };
      const { data: doAnuncio } = !daCampanha && anuncio?.adId
        ? await supabase.from("lead_sources").select("id, sdr_agent_id")
          .eq("form_id", anuncio.adId).eq("active", true).maybeSingle()
        : { data: null };
      // Sem anúncio (24/10/2026): a origem "WhatsApp · Direto"; na falta dela,
      // a geral do WhatsApp.
      const { data: direto } = !anuncio
        ? await supabase.from("lead_sources").select("id, sdr_agent_id").eq("code", "whatsapp_direto").eq("active", true).maybeSingle()
        : { data: null };
      const { data: geral } = daCampanha || doAnuncio || direto
        ? { data: null }
        : await supabase.from("lead_sources").select("id, sdr_agent_id").eq("code", "whatsapp_ads").maybeSingle();
      const origem = (daCampanha ?? doAnuncio ?? direto ?? geral) as OrigemAnuncio | null;
      // 0335: sem telefone o robô de IA não atende — pedimos o telefone (abaixo)
      // e a conversa fica com o corretor.
      const agente = phone ? origem?.sdr_agent_id ?? null : null;
      const { data: lead, error: leadErr } = await supabase
        .from("leads")
        .insert({
          full_name: msg.nome?.trim() || "Lead do WhatsApp",
          phone,
          phone_raw: phone,
          whatsapp_user_id: contato.userId,
          status: "queued",
          funnel_stage: "new",
          source_id: origem?.id ?? null,
          ad_id: anuncio?.adId ?? null,
          ad_name: anuncio?.titulo ?? null,
          campaign_id: campanha?.id ?? null,
          campaign_name: campanha?.nome ?? null,
          utm_source: anuncio ? "whatsapp_ads" : "whatsapp",
          utm_medium: anuncio ? "click_to_whatsapp" : null,
          landing_page: anuncio?.url ?? null,
          raw_payload: { whatsapp_anuncio: anuncio ?? null, primeira_mensagem: corpoDaMensagem(msg) },
        })
        .select("id")
        .single();
      if (leadErr) {
        console.error("whatsapp-inbound: falha ao criar lead do anúncio —", leadErr.message);
        await registrar(msg, contato, "agent_error", { detail: `falha ao criar lead do anúncio: ${leadErr.message}` });
        return null;
      }
      const leadId = lead.id as string;
      const { data: conv, error: convErr } = await supabase
        .from("sdr_conversations")
        // Com agente, a IA atende e a roleta espera (o dreno pula conversa
        // `active`); sem agente, a conversa fica com o corretor.
        .insert(agente ? { lead_id: leadId, agent_id: agente, status: "active" } : { lead_id: leadId, status: "human" })
        .select("id")
        .single();
      if (convErr) {
        // O lead já está na roleta; só a conversa ficou de fora.
        console.error("whatsapp-inbound: falha ao abrir conversa do anúncio —", convErr.message);
        await registrar(msg, contato, "agent_error", { leadId, detail: `lead criado, conversa não: ${convErr.message}` });
        return null;
      }
      if (!phone) await pedirTelefone(contato, conv.id as string);
      return { id: conv.id as string, lead_id: leadId, robo: agente !== null };
    };

    /**
     * Lead que chegou só com o BSUID (0335): o robô pede o telefone na hora,
     * pelo `recipient`. Sem resposta em 15 min, a roleta entrega mesmo assim
     * (`assign_queued_leads`) e o corretor fala pelo chat do CRM.
     */
    const pedirTelefone = async (contato: Contato, conversationId: string) => {
      try {
        const enviado = await sendWhatsAppTextPara({ recipient: contato.userId }, PEDIDO_DE_TELEFONE);
        if (!enviado.ok) {
          console.error("whatsapp-inbound: a Meta recusou o pedido de telefone pelo BSUID");
          return;
        }
        const { error } = await supabase.from("sdr_messages").insert({
          conversation_id: conversationId, author: "agent", body: PEDIDO_DE_TELEFONE,
          provider_message_id: (enviado.data as { messages?: { id?: string }[] })?.messages?.[0]?.id ?? null,
        });
        if (error) console.error("whatsapp-inbound: pedido de telefone enviado, não gravado —", error.message);
      } catch (e) {
        console.error("whatsapp-inbound: WhatsApp indisponível no pedido de telefone —", e instanceof Error ? e.message : String(e));
      }
    };

    /** A mensagem já entrou na conversa (réplica): nada a baixar. */
    const jaNaConversa = async (providerMessageId: string) => {
      const { data } = await supabase
        .from("sdr_messages").select("id").eq("provider_message_id", providerMessageId).maybeSingle();
      return data !== null;
    };

    /**
     * Reserva o áudio antes do download e devolve a hora da chegada, que é a
     * posição dele no teto do dia. Se o id já tem linha, `decidirReentrega`
     * diz se é duplicata (200), se esta entrega assume a reserva vencida, ou
     * se a Meta tem de tentar de novo (503). O UPDATE condicional da retomada
     * só devolve a linha a uma entrega; a que perde a corrida também leva 503.
     * Falha do banco leva 503: com 200 a Meta desistia do áudio.
     */
    const reservar = async (
      msg: InboundMessage,
      contato: Contato,
      alvo: Alvo,
    ): Promise<{ chegada: string } | "duplicata" | "tentar_de_novo"> => {
      const tabela = () => supabase.from("whatsapp_inbound_messages");
      const { data, error } = await tabela().insert({
        provider_message_id: msg.id,
        from_phone: contato.phone,
        from_user_id: contato.userId,
        body: corpoDaMensagem(msg),
        lead_id: alvo.lead_id,
        conversation_id: alvo.id,
        outcome: RESERVA.outcome,
        detail: RESERVA.detail,
        media_type: "audio",
      }).select("created_at").single();
      if (!error) return { chegada: data.created_at as string };
      if (error.code !== "23505") {
        console.error("whatsapp-inbound: falha ao reservar o áudio —", error.message);
        return "tentar_de_novo";
      }
      const { data: linha, error: lerErr } = await tabela()
        .select("outcome, detail, reserved_at").eq("provider_message_id", msg.id).maybeSingle();
      if (lerErr || !linha) {
        console.error("whatsapp-inbound: falha ao ler a reserva do áudio —", lerErr?.message ?? "linha sumiu");
        return "tentar_de_novo";
      }
      const decisao = decidirReentrega(linha, new Date());
      if (decisao === "duplicata") return "duplicata";
      if (decisao === "em_processamento") return "tentar_de_novo";

      const { data: assumida, error: assumirErr } = await tabela()
        .update({ detail: RESERVA_RETOMADA, reserved_at: new Date().toISOString() })
        .eq("provider_message_id", msg.id)
        .eq("outcome", RESERVA.outcome)
        .eq("detail", RESERVA.detail)
        .lt("reserved_at", minutosAtras(RESERVA_VENCE_MIN))
        .select("created_at")
        .maybeSingle();
      if (assumirErr) console.error("whatsapp-inbound: falha ao assumir a reserva vencida do áudio —", assumirErr.message);
      return assumida ? { chegada: assumida.created_at as string } : "tentar_de_novo";
    };

    /** Baixa e transcreve o áudio da conversa, com os dois tetos de custo. Todo erro daqui manda a conversa para humano. */
    /** O teto diário conta por telefone; quem só tem BSUID, pelo BSUID (0335). */
    const doContato = (contato: Contato): [string, string] =>
      contato.phone ? ["from_phone", contato.phone] : ["from_user_id", contato.userId ?? ""];

    const lerAudio = async (msg: InboundMessage, contato: Contato, chegada: string): Promise<string> => {
      if (!msg.mediaId) throw new Error("a Meta não mandou o id da mídia");
      // Conta as reservas do telefone até a deste áudio, inclusive: elas entram
      // antes do download, então entregas simultâneas se enxergam, e a posição
      // (pela chegada) não muda quando a reentrega retoma um áudio antigo. Com
      // conversa: o áudio de número sem destino não foi reservado nem pago.
      const { count, error } = await supabase
        .from("whatsapp_inbound_messages")
        .select("id", { count: "exact", head: true })
        .eq(...doContato(contato))
        .eq("media_type", "audio")
        .not("conversation_id", "is", null)
        .gte("created_at", inicioDoDiaEmSaoPaulo(new Date(chegada)))
        .lte("created_at", chegada);
      if (error) throw new Error(`não consegui conferir o limite diário de áudios: ${error.message}`);
      if (passouDoTetoDeAudios(count ?? 0)) {
        throw new Error(`limite de ${AUDIOS_POR_TELEFONE_DIA} áudios por telefone por dia atingido`);
      }
      const { blob, mimeType } = await downloadWhatsAppMedia(msg.mediaId, TETO_AUDIO_BYTES);
      return await transcreverAudio(blob, nomeDoAudio(mimeType || msg.mimeType));
    };

    /**
     * Lê a foto ou o PDF do lead (12/10/2026) para o robô. Sem reserva, ao
     * contrário do áudio: se a function morrer no meio, a Meta reenvia e a
     * leitura recomeça (a réplica já gravada é barrada antes, por `jaNaConversa`).
     * O teto diário conta as mídias do telefone já registradas hoje. Todo erro
     * daqui vira marcador na conversa e aviso ao SDR, nunca fala inventada.
     */
    const lerMidia = async (msg: InboundMessage, contato: Contato, leitura: LeituraDeMidia, alvo: Alvo): Promise<string> => {
      if (!msg.mediaId) throw new Error("a Meta não mandou o id da mídia");
      const { count, error } = await supabase
        .from("whatsapp_inbound_messages")
        .select("id", { count: "exact", head: true })
        .eq(...doContato(contato))
        .in("media_type", ["imagem", "documento"])
        .not("conversation_id", "is", null)
        .gte("created_at", inicioDoDiaEmSaoPaulo(new Date()));
      if (error) throw new Error(`não consegui conferir o limite diário de fotos e PDFs: ${error.message}`);
      if (passouDoTetoDeMidias(count ?? 0)) throw new Error("limite diário de fotos e PDFs lidos por telefone atingido");
      const { blob, mimeType } = await downloadWhatsAppMedia(msg.mediaId, leitura === "pdf" ? TETO_PDF_BYTES : TETO_IMAGEM_BYTES);
      // O arquivo vai para Anexos do lead antes da leitura: se a OpenAI falhar, o
      // corretor ainda tem o que o lead mandou.
      await guardarNosAnexos(msg, alvo, blob, mimeType);
      return await descreverMidia(blob, leitura, leitura === "pdf" ? "documento.pdf" : "imagem");
    };

    /**
     * Guarda a foto ou o PDF do lead em Anexos (bucket `lead-attachments`, a mesma
     * tabela do botão "Anexar arquivo"), sem dono (`uploaded_by` nulo). Uma chave
     * por mensagem: a réplica da Meta não duplica. Tentativa única e sem barrar o
     * atendimento: o bucket só aceita certos formatos (um gif, por exemplo, não),
     * e a falha vira aviso no log — o robô segue lendo.
     */
    const guardarNosAnexos = async (msg: InboundMessage, alvo: Alvo, blob: Blob, mimeType: string) => {
      if (!alvo.lead_id) return;
      const extensao = extensaoDaMidia(blob.type || mimeType);
      const caminho = caminhoDoAnexo(alvo.lead_id, msg.id, extensao);
      const nome = nomeDoAnexo({ tipo: msg.tipo, arquivo: msg.arquivo, extensao, quando: new Date() });
      const { error: envio } = await supabase.storage
        .from("lead-attachments").upload(caminho, blob, { contentType: blob.type || mimeType, upsert: false });
      if (envio) {
        console.warn("whatsapp-inbound: arquivo do lead não guardado —", envio.message);
        return;
      }
      const { error } = await supabase.from("lead_attachments").insert({
        lead_id: alvo.lead_id,
        storage_path: caminho,
        original_name: nome,
        stored_name: `${Date.now()}-${nome}`,
        mime_type: blob.type || mimeType,
        size_bytes: blob.size,
        uploaded_by: null,
      });
      if (error) {
        console.warn("whatsapp-inbound: anexo do lead não registrado —", error.message);
        await supabase.storage.from("lead-attachments").remove([caminho]);
      }
    };

    /**
     * Condicional no status de origem: se alguém mexeu na conversa no meio,
     * nada muda. Sem sessão, o gatilho da 0120 deixa a conversa humana SEM dono
     * — é o que manda o aviso ao SDR inteiro e não prende o lead na roleta.
     */
    const passarParaHumano = async (conversationId: string, de: "active" | "resolved") => {
      const { error } = await supabase
        .from("sdr_conversations").update({ status: "human" }).eq("id", conversationId).eq("status", de);
      if (error) console.error("whatsapp-inbound: falha ao passar a conversa para humano —", error.message);
    };

    /**
     * A reserva que ficou para trás: a edge morreu entre a reserva e o desfecho.
     * Sem isto o lead ficava sem resposta, sem o áudio na conversa e sem aviso.
     * Conta do `reserved_at`, e não da chegada: a retomada renova a hora, e uma
     * retomada viva não é dada como perdida.
     *
     * Se a mensagem já está na conversa, a edge morreu DEPOIS de tratá-la (no
     * envio da resposta, por exemplo): a reserva fecha sem mudar o desfecho,
     * então sem sino — "áudio falhou" ali seria falso. As demais viram
     * `audio_falhou`, que toca o sino (gatilho da 0121). Os dois UPDATEs são
     * condicionais na reserva vencida: duas varreduras não pegam a mesma linha.
     */
    const recuperarReservasPerdidas = async () => {
      const motivo = `a function parou no meio do áudio e a reserva venceu em ${RESERVA_PERDIDA_MIN} min`;
      const limite = minutosAtras(RESERVA_PERDIDA_MIN);
      const { data: abertas, error: abertasErr } = await supabase
        .from("whatsapp_inbound_messages")
        .select("provider_message_id")
        .eq("outcome", RESERVA.outcome)
        .like("detail", `${RESERVA.detail}%`)
        .lt("reserved_at", limite);
      if (abertasErr) {
        console.error("whatsapp-inbound: falha ao varrer reservas de áudio —", abertasErr.message);
        return;
      }
      const ids = (abertas ?? []).map((r) => r.provider_message_id as string);
      if (!ids.length) return;

      const { data: naConversa, error: naConversaErr } = await supabase
        .from("sdr_messages").select("provider_message_id").in("provider_message_id", ids);
      if (naConversaErr) {
        // Sem saber, não marca falha que pode ser falsa: a próxima varredura tenta de novo.
        console.error("whatsapp-inbound: falha ao conferir as reservas na conversa —", naConversaErr.message);
        return;
      }
      const tratadas = (naConversa ?? []).map((r) => r.provider_message_id as string);
      if (tratadas.length) {
        const { error: fecharErr } = await supabase
          .from("whatsapp_inbound_messages")
          .update({ detail: "reserva fechada pela varredura: a mensagem já estava na conversa" })
          .eq("outcome", RESERVA.outcome)
          .like("detail", `${RESERVA.detail}%`)
          .lt("reserved_at", limite)
          .in("provider_message_id", tratadas);
        if (fecharErr) console.error("whatsapp-inbound: falha ao fechar reserva já tratada —", fecharErr.message);
      }
      const perdidas = ids.filter((id) => !tratadas.includes(id));
      if (!perdidas.length) return;

      const { data, error } = await supabase
        .from("whatsapp_inbound_messages")
        .update({ outcome: "audio_falhou", body: AUDIO_NAO_TRANSCRITO, detail: motivo })
        .eq("outcome", RESERVA.outcome)
        .like("detail", `${RESERVA.detail}%`)
        .lt("reserved_at", limite)
        .in("provider_message_id", perdidas)
        .select("provider_message_id, conversation_id");
      if (error) {
        console.error("whatsapp-inbound: falha ao varrer reservas de áudio —", error.message);
        return;
      }
      for (const r of data ?? []) {
        const conversationId = r.conversation_id as string | null;
        if (!conversationId) continue;
        // A linha do lead leva o id da Meta: uma edge antiga ainda viva bate no
        // único ao gravar e para, em vez de o robô responder na conversa humana.
        const { error: gravarErr } = await supabase.from("sdr_messages").insert([
          { conversation_id: conversationId, author: "lead", body: AUDIO_NAO_TRANSCRITO, provider_message_id: r.provider_message_id, media_type: "audio", media_id: null },
          { conversation_id: conversationId, author: "system", body: `Áudio do lead não transcrito (${motivo}). Peça ao lead para repetir por escrito.`, provider_message_id: null, media_type: null, media_id: null },
        ]);
        // Já estava na conversa: o áudio foi tratado e só o desfecho não ficou gravado.
        if (gravarErr?.code === "23505") continue;
        if (gravarErr) console.error("whatsapp-inbound: falha ao gravar o áudio perdido na conversa —", gravarErr.message);
        await passarParaHumano(conversationId, "active");
      }
    };

    const linhaDoLead = (msg: InboundMessage, conversationId: string, corpo: string) => ({
      conversation_id: conversationId,
      author: "lead",
      body: corpo,
      provider_message_id: msg.id,
      media_type: msg.tipo === "texto" ? null : msg.tipo,
      media_id: msg.mediaId,
    });

    /**
     * Grava na conversa. `false` = não gravou: réplica (a mensagem já está lá)
     * ou falha — e a falha fica registrada como `agent_error`, que avisa o SDR.
     */
    const gravarNaConversa = async (
      msg: InboundMessage,
      contato: Contato,
      extra: Registro,
      linhas: Record<string, unknown>[],
    ) => {
      const { error } = await supabase.from("sdr_messages").insert(linhas);
      if (!error) return true;
      if (error.code !== "23505") {
        console.error("whatsapp-inbound: falha ao gravar na conversa —", error.message);
        await registrar(msg, contato, "agent_error", {
          ...extra,
          detail: `falha ao gravar a mensagem na conversa: ${error.message}`,
        });
      }
      return false;
    };

    /**
     * Sócio ou administrador (0336): o clique em "Receber relatório" recebe o
     * relatório; o resto do que ele escrever sem conversa aberta só fica
     * registrado. Nos dois casos, nada de lead nem roleta.
     */
    const atenderDestinatario = async (msg: InboundMessage, contato: Contato): Promise<boolean> => {
      const phone = contato.phone;
      if (!phone) return false;
      // 01/12/2026: a consulta falhou num travamento do banco (30/11, 09:16) e o
      // clique em "Receber relatório" caiu como número da casa — registrado como
      // ignorado, sem resposta. Tenta de novo e, se seguir falhando, vale a
      // lista fixa dos números da casa.
      const conferir = () => supabase.rpc("relatorio_meta_e_destinatario", { p_telefone: phone });
      let { data: ehDestinatario, error } = await conferir();
      if (error) {
        await new Promise((r) => setTimeout(r, 1500));
        ({ data: ehDestinatario, error } = await conferir());
      }
      if (error) {
        console.error("whatsapp-inbound: falha ao conferir destinatário do relatório —", error.message);
        ehDestinatario = numeroIgnorado(phone);
      }
      if (ehDestinatario !== true) return false;
      const mensal = msg.tipo === "texto" && pedeRelatorioMensal(msg.text);
      const quinzenal = msg.tipo === "texto" && pedeRelatorioQuinzenal(msg.text);
      if (!(msg.tipo === "texto" && (pedeRelatorio(msg.text) || mensal || quinzenal))) {
        if (await conversaDoContato(contato, false)) return false;
        await registrar(msg, contato, "ignorado", { detail: "sócio/administrador sem conversa aberta" });
        return true;
      }
      let status: "relatorio_enviado" | "relatorio_falhou" = "relatorio_falhou";
      let erro: string | null = null;
      const { data: texto, error: txtErr } = await supabase.rpc(
        mensal ? "meta_relatorio_mensal_whatsapp_texto"
          : quinzenal ? "meta_relatorio_quinzenal_whatsapp_texto"
          : "meta_relatorio_whatsapp_texto",
      );
      if (txtErr || typeof texto !== "string") {
        erro = `relatório não montado: ${txtErr?.message ?? "vazio"}`;
      } else {
        try {
          const enviado = await sendWhatsAppTextPara({ to: phone }, texto);
          if (enviado.ok) status = "relatorio_enviado";
          else erro = "a Meta recusou o relatório";
        } catch (e) {
          erro = e instanceof Error ? e.message : String(e);
        }
      }
      if (erro) console.error("whatsapp-inbound: relatório da Meta não enviado —", erro);
      const { error: regErr } = await supabase.from("relatorio_meta_envios")
        .insert({ telefone: phone, status, erro: erro?.slice(0, 300) ?? null });
      if (regErr) console.error("whatsapp-inbound: envio do relatório não registrado —", regErr.message);
      await registrar(msg, contato, "relatorio", { detail: status });
      handled++;
      return true;
    };

    const processar = async (msg: InboundMessage, contato: Contato) => {
      const phone = contato.phone;
      if (await atenderDestinatario(msg, contato)) return;
      // Números da casa (relatório): só o registro, antes de qualquer conversa ou IA.
      if (phone && numeroIgnorado(phone)) {
        await registrar(msg, contato, "ignorado");
        return;
      }
      let conversa = await conversaDoContato(contato, true);
      const remarketing = conversa || !phone ? null : await contatoDeRemarketing(phone);
      if (!conversa && !remarketing) conversa = await conversaDoContato(contato, false);
      // Conversa arquivada por falta de resposta (0263): o lead voltou, o robô
      // retoma de onde parou.
      if (conversa?.status === "abandoned") {
        const { data: retomou, error: retErr } = await supabase.rpc("sdr_retomar_conversa", { p_conversation_id: conversa.id });
        if (retErr) console.error("whatsapp-inbound: falha ao retomar conversa arquivada —", retErr.message);
        if (retomou === true) conversa = { ...conversa, status: "active" };
      }
      const rota = decidirRota(conversa, remarketing !== null);

      if (rota === "sem_destino") {
        // Nada é baixado nem transcrito para quem não tem conversa: fica o
        // registro (a mídia, no marcador) e o aviso do gatilho da 0083.
        await registrar(msg, contato, "unmatched");
        return;
      }

      const alvo = rota === "remarketing" && remarketing ? await abrirRemarketing(msg, contato, remarketing)
        : rota === "anuncio" ? await abrirAnuncio(msg, contato)
        : conversa;
      if (!alvo) return; // a falha ao abrir o atendimento já ficou registrada
      const extra: Registro = { leadId: alvo.lead_id, conversationId: alvo.id };

      // 0335: quem chegou só com o BSUID e respondeu o pedido com o telefone.
      if (!phone && alvo.lead_id && msg.tipo === "texto") {
        const informado = extrairTelefone(msg.text);
        if (informado) {
          const { error } = await supabase.from("leads")
            .update({ phone: informado, phone_raw: informado })
            .eq("id", alvo.lead_id).is("phone", null);
          if (error) console.error("whatsapp-inbound: falha ao gravar o telefone informado —", error.message);
        }
      }

      let chegada = "";
      if (msg.tipo === "audio") {
        if (await jaNaConversa(msg.id)) return;
        const reserva = await reservar(msg, contato, alvo);
        if (reserva === "duplicata") return;
        if (reserva === "tentar_de_novo") {
          retentar = true;
          return;
        }
        chegada = reserva.chegada;
        extra.reservada = true;
      }

      // Foto e PDF: a réplica da Meta não paga a leitura duas vezes.
      const midiaLida = msg.tipo === "imagem" || msg.tipo === "documento";
      if (midiaLida && await jaNaConversa(msg.id)) return;

      const plano = await planejar(
        msg, alvo.robo ? "robo" : rota, () => lerAudio(msg, contato, chegada),
        (leitura) => lerMidia(msg, contato, leitura, alvo),
      );

      if (plano.acao === "anexar") {
        if (!(await gravarNaConversa(msg, contato, extra, [linhaDoLead(msg, alvo.id, plano.corpo)]))) return;
        if (plano.humanoDe) await passarParaHumano(alvo.id, plano.humanoDe);
        await registrar(msg, contato, plano.desfecho, { ...extra, body: plano.corpo, detail: plano.detalhe });
        handled++;
        return;
      }

      if (plano.acao === "passar_para_humano") {
        console.warn("whatsapp-inbound: áudio não transcrito —", plano.motivo);
        // Primeiro o status: se a gravação falhar depois, o robô já não fala.
        if (plano.humanoDe) await passarParaHumano(alvo.id, plano.humanoDe);
        const aviso = `Áudio do lead não transcrito (${plano.motivo.slice(0, 300)}).` +
          (plano.humanoDe === "active" ? " A conversa passou para atendimento humano e o robô não respondeu." : "") +
          " Peça ao lead para repetir por escrito.";
        const gravou = await gravarNaConversa(msg, contato, extra, [
          linhaDoLead(msg, alvo.id, AUDIO_NAO_TRANSCRITO),
          { conversation_id: alvo.id, author: "system", body: aviso, provider_message_id: null, media_type: null, media_id: null },
        ]);
        if (!gravou) return;
        await registrar(msg, contato, "audio_falhou", { ...extra, body: AUDIO_NAO_TRANSCRITO, detail: plano.motivo });
        handled++;
        return;
      }

      try {
        const turn = await runSdrAgentTurn(supabase, {
          conversationId: alvo.id,
          message: plano.texto,
          providerMessageId: msg.id,
          leadMessageExtra: msg.tipo === "audio" || midiaLida ? { media_type: msg.tipo, media_id: msg.mediaId } : undefined,
        });

        // Um balão por parágrafo, em ordem: o seguinte só sai depois do anterior.
        try {
          for (const balao of baloesDaResposta(turn.reply)) {
            const sent = await sendWhatsAppTextPara({ to: phone, recipient: contato.userId }, balao);
            if (!sent.ok) {
              console.error("whatsapp-inbound: falha ao responder conversa", alvo.id);
              break;
            }
          }
        } catch (e) {
          console.error("whatsapp-inbound: WhatsApp indisponível —", e instanceof Error ? e.message : String(e));
        }

        // Fora do perfil: o lead vai para a base (ou descartado, se for
        // candidato), não para o corretor. Continua contando nos relatórios
        // (nasceu na chegada). Lead já com corretor não é mexido.
        if (turn.disqualified && alvo.lead_id) {
          // Candidato (agente que não é de compra) vai para descartado (0263).
          const { error: baseErr } = await supabase.rpc("sdr_tirar_lead_da_fila", {
            p_conversation_id: alvo.id, p_motivo: "SDR IA: fora do perfil",
          });
          if (baseErr) console.error("whatsapp-inbound: falha ao tirar lead fora do perfil da fila —", baseErr.message);
        }

        if (turn.qualified) {
          const { error: handErr } = await supabase.rpc("sdr_handoff", { p_conversation_id: alvo.id });
          if (handErr) {
            console.error("whatsapp-inbound: sdr_handoff falhou —", handErr.message);
          } else {
            console.log("whatsapp-inbound: conversa", alvo.id, "qualificada e devolvida à roleta");
          }
        }
        await registrar(msg, contato, rota === "remarketing" ? "remarketing_lead" : "sdr_turn", {
          ...extra,
          body: plano.texto,
        });
        handled++;
      } catch (e) {
        if (e instanceof DuplicateMessageError) {
          // Replay da Meta: já processada, ACK silencioso.
          return;
        }
        const motivo = e instanceof Error ? e.message : String(e);
        console.error("whatsapp-inbound: turno falhou —", motivo);
        // O áudio não é reprocessado (a reserva barra a reentrega): a
        // transcrição, já paga, fica na conversa para o SDR ler o que o lead
        // disse. O texto segue como sempre — só no registro, com o motivo.
        if ((msg.tipo === "audio" || midiaLida) && !(await gravarNaConversa(msg, contato, extra, [linhaDoLead(msg, alvo.id, plano.texto)]))) {
          return;
        }
        await registrar(msg, contato, "agent_error", { ...extra, body: plano.texto, detail: motivo });
      }
    };

    // Falha na varredura não pode barrar as mensagens deste POST.
    await recuperarReservasPerdidas().catch((e) =>
      console.error("whatsapp-inbound: varredura de reservas falhou —", e instanceof Error ? e.message : String(e))
    );

    // 0335: o que não vira atendimento fica registrado, com o payload cru.
    for (const d of descartadas) {
      const { error } = await supabase.from("whatsapp_inbound_messages").upsert({
        provider_message_id: d.id ?? `descartado:${crypto.randomUUID()}`,
        from_phone: normalizePhone(d.from),
        from_user_id: d.userId,
        body: `[${d.tipo || "sem tipo"}]`,
        outcome: d.motivo,
        detail: d.tipo ? `tipo ${d.tipo}` : null,
        payload: d.payload,
      }, { onConflict: "provider_message_id", ignoreDuplicates: true });
      if (error) console.error("whatsapp-inbound: falha ao registrar mensagem descartada —", error.message);
    }

    for (const msg of messages) {
      const contato: Contato = { phone: normalizePhone(msg.from), userId: msg.userId ?? null };
      if (!contato.phone && !contato.userId) {
        console.warn("whatsapp-inbound: mensagem sem telefone utilizável, descartada");
        await registrar(msg, contato, "descartado_sem_telefone", { detail: "telefone inválido e sem BSUID" });
        continue;
      }
      await processar(msg, contato);
    }

    // 503 só para áudio sem desfecho: a Meta reenvia o POST inteiro com recuo
    // por horas, e o resto dele já tratado cai na idempotência. Fora isso, 200:
    // replays só duplicariam trabalho.
    if (retentar) {
      return new Response(
        JSON.stringify({ success: false, retry: true, received: messages.length, handled, registradas }),
        { status: 503, headers: { ...corsHeaders, "Content-Type": "application/json" } },
      );
    }
    return ok({ success: true, received: messages.length, handled, registradas });
  } catch (error) {
    console.error("whatsapp-inbound error:", error);
    return ok({ success: false });
  }
});
