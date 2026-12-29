// Elixer — WhatsApp automático (Cloud API, número 311 649 9736, cuenta "Elixer Colombia")
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const APP_ID = "3035049153518327";
const G = "https://graph.facebook.com/v21.0";
const TEMPLATE = "confirmacion_pedido_v1";
const REMINDER = "recordatorio_confirmacion_v1";
const REMIND_AFTER_H = 3;
const TEAM_WA = "304 144 3377";
const TEAM_LINK = "https://wa.me/573041443377";
const WABA = "1732182198499692";
const THANKS = "¡Listo! Muchas gracias por confirmar 🙌 En un momento te estará llegando el número de guía de tu pedido 💛";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hook-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

async function secrets(): Promise<Record<string, string>> {
  const { data } = await sb.from("app_secrets").select("name,value").in("name", ["WA_TOKEN", "WA_PHONE_ID", "WA_VERIFY_TOKEN", "MS_HOOK_TOKEN", "WA_AUTO_START", "WA_AUTO_ON", "MASTERSHOP_API_KEY", "WA_TRACKING_ON"]);
  return Object.fromEntries((data || []).map((r: any) => [r.name, r.value]));
}

const norm = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim();
function phone57(p: string) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 10) d = "57" + d;
  return d;
}
const oneLine = (s: string) => String(s || "").replace(/[\n\t]+/g, " ").replace(/ {4,}/g, "   ").trim() || "-";

async function waSend(S: Record<string, string>, body: unknown) {
  const r = await fetch(`${G}/${S.WA_PHONE_ID}/messages`, {
    method: "POST",
    headers: { Authorization: "Bearer " + S.WA_TOKEN, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return await r.json();
}
async function sendText(S: Record<string, string>, to: string, text: string, orderId?: string) {
  const r = await waSend(S, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text, preview_url: false } });
  await sb.from("wa_log").insert({ direction: "out", phone: to, order_id: orderId || null, kind: "text", text, payload: r });
  return r;
}

function templateBody(o: any, to: string) {
  const first = String(o.customer_name || "").trim().split(/\s+/)[0] || "";
  const prods = (Array.isArray(o.products) ? o.products : [])
    .map((p: any) => (p.qty && p.qty > 1 ? p.qty + "× " : "") + p.name).join(", ");
  const total = "$" + Number(o.total_cop || 0).toLocaleString("es-CO");
  const addr = `${o.customer_address || "-"}, ${o.customer_city || "-"}`;
  return {
    messaging_product: "whatsapp", to, type: "template",
    template: {
      name: TEMPLATE, language: { code: "es" },
      components: [{ type: "body", parameters: [first, prods, total, addr].map((t) => ({ type: "text", text: oneLine(t).slice(0, 900) })) }],
    },
  };
}

async function sendConfirm(S: Record<string, string>, o: any) {
  const to = phone57(o.customer_phone);
  const r = await waSend(S, templateBody(o, to));
  await sb.from("wa_log").insert({ direction: "out", phone: to, order_id: o.id, kind: "template", text: TEMPLATE, payload: r });
  if (r.messages?.[0]?.id) {
    await sb.from("orders").update({
      confirm_msg: "wa_auto", confirm_msg_sent_at: new Date().toISOString(),
      notes: (o.notes || "") + "\n[auto] Confirmación enviada por WhatsApp automático (311 649 9736).",
    }).eq("id", o.id);
    return { ok: true };
  }
  return { ok: false, error: r.error?.message || r };
}

function bogotaHour() {
  return Number(new Date().toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "America/Bogota" }));
}

// ── Seguimiento del envío (guía, reparto, oficina, novedad, entregado). Se activa con WA_TRACKING_ON = 1 ──
const TRACK_TPL: Record<string, string> = { guia: "envio_guia_v1", reparto: "envio_reparto_v1", oficina: "envio_oficina_v1", novedad: "envio_novedad_v1", entregado: "envio_entregado_v1" };
async function sendTracking(S: Record<string, string>) {
  const { data: q } = await sb.from("wa_queue").select("id,order_id,kind,created_at").is("sent_at", null).order("id").limit(30);
  const out: unknown[] = [];
  for (const it of q || []) {
    const old = Date.now() - new Date(it.created_at).getTime() > 36 * 3600e3;
    if (S.WA_TRACKING_ON !== "1" || old) { await sb.from("wa_queue").update({ sent_at: new Date().toISOString(), result: { skipped: S.WA_TRACKING_ON !== "1" ? "apagado" : "vencido" } }).eq("id", it.id); continue; }
    const { data: o } = await sb.from("orders").select("*").eq("id", it.order_id).single();
    if (!o) continue;
    const to = phone57(o.customer_phone);
    const first = String(o.customer_name || "").trim().split(/\s+/)[0] || "";
    const guia = String(o.tracking_code || "-");
    const carrier = (String(o.notes || "").match(/Guía (\S+) \d/) || [])[1] || "InterRapidísimo";
    const paid = o.payment_method === "addi" && o.addi_status === "APPROVED";
    const total = paid ? "nada, ya está pagado" : "$" + Number(o.total_cop || 0).toLocaleString("es-CO");
    const city = String(o.customer_city || "").split(",")[0] || "-";
    const nov = ((String(o.notes || "").match(/NOVEDAD: ([^\n·]+)/g) || []).pop() || "").replace("NOVEDAD: ", "").trim() || "por favor comunícate con nosotros";
    const params: Record<string, string[]> = {
      guia: [first, carrier, guia, o.tracking_url || "https://www.interrapidisimo.com/sigue-tu-envio/"],
      reparto: [first, guia, total],
      oficina: [first, carrier, city, guia],
      novedad: [first, guia, nov],
      entregado: [first],
    };
    const name = TRACK_TPL[it.kind];
    const r = await waSend(S, { messaging_product: "whatsapp", to, type: "template", template: { name, language: { code: "es" }, components: [{ type: "body", parameters: params[it.kind].map((t) => ({ type: "text", text: oneLine(t).slice(0, 300) })) }] } });
    await sb.from("wa_log").insert({ direction: "out", phone: to, order_id: o.id, kind: "template", text: name, payload: r });
    if (r.messages?.[0]?.id) await sb.from("wa_queue").update({ sent_at: new Date().toISOString(), result: r }).eq("id", it.id);
    else await sb.from("wa_queue").update({ result: r }).eq("id", it.id);
    out.push({ kind: it.kind, ok: !!r.messages });
  }
  return out;
}

async function sendPending(S: Record<string, string>) {
  const h = bogotaHour();
  if (h < 8 || h >= 21) return { ok: true, skipped: "fuera de horario (8am-9pm)" };
  const tracking = await sendTracking(S);
  if (S.WA_AUTO_ON !== "1") return { ok: true, skipped: "confirmación apagada", tracking };
  const since = S.WA_AUTO_START || new Date().toISOString();
  const { data: rows } = await sb.from("orders").select("*")
    .eq("ms_status", "Por Confirmar").is("confirm_msg_sent_at", null).gte("created_at", since).limit(20);
  const out: unknown[] = [];
  for (const o of rows || []) {
    if (o.payment_method === "addi" && o.addi_status === "APPROVED") continue;
    if (phone57(o.customer_phone).length !== 12) continue;
    out.push({ id: o.id, r: await sendConfirm(S, o) });
  }
  // Recordatorio único a quien no ha respondido la confirmación en REMIND_AFTER_H horas
  const cutoff = new Date(Date.now() - REMIND_AFTER_H * 3600e3).toISOString();
  const { data: rem } = await sb.from("orders").select("*")
    .eq("confirm_msg", "wa_auto").is("confirm_reply", null).is("confirm_reminder_at", null)
    .eq("ms_status", "Por Confirmar").lte("confirm_msg_sent_at", cutoff).limit(20);
  const rems: unknown[] = [];
  for (const o of rem || []) {
    const to = phone57(o.customer_phone);
    const first = String(o.customer_name || "").trim().split(/\s+/)[0] || "";
    const prods = (Array.isArray(o.products) ? o.products : []).map((p: any) => p.name).join(", ");
    const r = await waSend(S, { messaging_product: "whatsapp", to, type: "template", template: { name: REMINDER, language: { code: "es" }, components: [{ type: "body", parameters: [first, prods].map((t) => ({ type: "text", text: oneLine(t).slice(0, 300) })) }] } });
    await sb.from("wa_log").insert({ direction: "out", phone: to, order_id: o.id, kind: "template", text: REMINDER, payload: r });
    if (r.messages?.[0]?.id) {
      await sb.from("orders").update({ confirm_reminder_at: new Date().toISOString(), notes: (o.notes || "") + "\n[auto] Recordatorio de confirmación enviado (311 649 9736)." }).eq("id", o.id);
    }
    rems.push({ id: o.id, ok: !!r.messages });
  }
  return { ok: true, sent: out, reminders: rems, tracking };
}

async function confirmInMastershop(S: Record<string, string>, orderId: string) {
  const r = await fetch(`${Deno.env.get("SUPABASE_URL")}/functions/v1/mastershop?action=confirm_hook&id=${orderId}`, {
    method: "POST", headers: { "x-hook-token": S.MS_HOOK_TOKEN, "Content-Type": "application/json" }, body: "{}",
  });
  return await r.json().catch(() => ({}));
}

async function handleIncoming(S: Record<string, string>, m: any) {
  const from = String(m.from || "");
  let text = "";
  if (m.type === "text") text = m.text?.body || "";
  else if (m.type === "button") text = m.button?.text || m.button?.payload || "";
  else if (m.type === "interactive") text = m.interactive?.button_reply?.title || m.interactive?.list_reply?.title || "";
  else text = `[${m.type}]`;
  const last10 = from.slice(-10);
  const { data: list } = await sb.from("orders")
    .select("id,customer_name,notes,ms_status,ms_order_id,confirm_reply,status")
    .ilike("customer_phone", "%" + last10).eq("confirm_msg", "wa_auto")
    .order("created_at", { ascending: false }).limit(1);
  const o = list?.[0];
  await sb.from("wa_log").insert({ direction: "in", phone: from, order_id: o?.id || null, kind: m.type, text, payload: m });
  const t = norm(text);
  const isYes = /^(si|sii+|confirmo|confirmado|claro|dale|listo|ok|okay)\b/.test(t) || t.includes("lo recibo");
  const isNo = /^(no\b|no puedo|cancel)/.test(t) || t.includes("no puedo recibir");
  if (!o) {
    if (isYes) await sendText(S, from, THANKS);
    else await sendText(S, from, `Hola 👋 Este número de Elixer Colombia es solo para confirmar pedidos. Para hacer un pedido o resolver cualquier duda, toca aquí y escríbenos a nuestro WhatsApp de atención 💛\n\n👉 ${TEAM_LINK}`);
    return;
  }
  const d = new Date().toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });
  if (isYes && o.ms_status === "Por Confirmar" && !o.confirm_reply) {
    await sb.from("orders").update({ confirm_reply: "si", confirm_reply_at: new Date().toISOString(), notes: (o.notes || "") + `\n[${d}] La clienta respondió "${text}" al WhatsApp automático.` }).eq("id", o.id);
    const r = await confirmInMastershop(S, o.id);
    if (r?.ok) {
      await sendText(S, from, THANKS, o.id);
    } else {
      await sb.from("orders").update({ ms_error: "No se pudo confirmar solo: " + JSON.stringify(r).slice(0, 500) }).eq("id", o.id);
      await sendText(S, from, THANKS, o.id);
    }
    return;
  }
  if (isNo && !o.confirm_reply) {
    // No lo puede recibir: se anula en el CRM y se cancela en Mastershop (no contamos con ese pedido)
    let cancelOk = false;
    if (o.ms_order_id && o.ms_status === "Por Confirmar") {
      const r = await fetch(`https://prod.api.mastershop.com/api/orders/${o.ms_order_id}`, {
        method: "PUT", headers: { "ms-api-key": S.MASTERSHOP_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify({ idStatus: 9 }),
      });
      cancelOk = r.ok;
    }
    await sb.from("orders").update({
      confirm_reply: "no", confirm_reply_at: new Date().toISOString(), status: "anulado",
      ...(cancelOk ? { ms_status: "Cancelada", ms_synced_at: new Date().toISOString() } : {}),
      notes: (o.notes || "") + `\n[${d}] La clienta respondió "${text}" (NO puede recibir). Anulado${cancelOk ? " y cancelado en Mastershop" : ""} automáticamente.`,
    }).eq("id", o.id);
    await sendText(S, from, `Entendido, gracias por avisarnos 🙏 Cancelamos este pedido. Si más adelante quieres hacer un pedido, toca aquí y escríbenos con gusto 💛\n\n👉 ${TEAM_LINK}`, o.id);
    return;
  }
  await sb.from("orders").update({ notes: (o.notes || "") + `\n[${d}] Mensaje de la clienta al WhatsApp automático: "${text.slice(0, 300)}"` }).eq("id", o.id);
  if (!o.confirm_reply) {
    await sendText(S, from, `Gracias por escribirnos 💛 Para confirmar tu pedido toca el botón *SÍ, LO RECIBO*. Si tienes otra duda, toca aquí y escríbenos a nuestro WhatsApp de atención:\n\n👉 ${TEAM_LINK}`, o.id);
  } else {
    await sendText(S, from, `Gracias por escribirnos 💛 Este número es solo para confirmar pedidos. Para cualquier duda o un nuevo pedido, toca aquí y escríbenos a nuestro WhatsApp de atención:\n\n👉 ${TEAM_LINK}`, o.id);
  }
}

async function storeToken(tok: string) {
  const r = await fetch(`${G}/debug_token?input_token=${encodeURIComponent(tok)}&access_token=${encodeURIComponent(tok)}`).then((x) => x.json());
  const d = r.data || {};
  if (!d.is_valid || String(d.app_id) !== APP_ID || d.type !== "SYSTEM_USER") return { ok: false, error: "token no válido" };
  await sb.from("app_secrets").upsert({ name: "WA_TOKEN", value: tok }, { onConflict: "name" });
  return { ok: true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  const action = url.searchParams.get("action");
  try {
    const S = await secrets();
    if (req.method === "GET") {
      if (url.searchParams.get("hub.mode") === "subscribe" && url.searchParams.get("hub.verify_token") === S.WA_VERIFY_TOKEN) {
        return new Response(url.searchParams.get("hub.challenge") || "", { status: 200 });
      }
      return new Response("forbidden", { status: 403 });
    }
    if (action === "store_token") {
      const b = await req.json().catch(() => ({}));
      return json(await storeToken(String(b.token || "")));
    }
    if (action === "send_pending") {
      if (req.headers.get("x-hook-token") !== S.MS_HOOK_TOKEN) return json({ error: "no autorizado" }, 401);
      return json(await sendPending(S));
    }
    if (action === "templates") {
      if (req.headers.get("x-hook-token") !== S.MS_HOOK_TOKEN) return json({ error: "no autorizado" }, 401);
      const b = await req.json().catch(() => ({}));
      const created: unknown[] = [];
      for (const t of (b.create || [])) {
        const r = await fetch(`${G}/${WABA}/message_templates`, { method: "POST", headers: { Authorization: "Bearer " + S.WA_TOKEN, "Content-Type": "application/json" }, body: JSON.stringify(t) }).then((x) => x.json());
        created.push({ name: t.name, r });
      }
      const list = await fetch(`${G}/${WABA}/message_templates?fields=name,status,rejected_reason&limit=50&access_token=${S.WA_TOKEN}`).then((x) => x.json());
      return json({ created, list: list.data });
    }
    if (action === "send_test") {
      if (req.headers.get("x-hook-token") !== S.MS_HOOK_TOKEN) return json({ error: "no autorizado" }, 401);
      const b = await req.json().catch(() => ({}));
      const to = phone57(url.searchParams.get("to") || "");
      if (b.order_id) {
        const { data: o } = await sb.from("orders").select("*").eq("id", b.order_id).single();
        return json(await waSend(S, templateBody(o, to)));
      }
      return json(await sendText(S, to, b.text || "Prueba"));
    }
    const payload = await req.json().catch(() => ({}));
    for (const e of payload.entry || []) {
      for (const c of e.changes || []) {
        const v = c.value || {};
        for (const m of v.messages || []) await handleIncoming(S, m);
        for (const st of v.statuses || []) {
          if (st.status === "failed") await sb.from("wa_log").insert({ direction: "status", phone: st.recipient_id, kind: "failed", text: JSON.stringify(st.errors || []).slice(0, 500), payload: st });
        }
      }
    }
    return json({ ok: true });
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});

