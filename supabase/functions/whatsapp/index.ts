// Elixer — WhatsApp automático (Cloud API, número 311 649 9736, cuenta "Elixer Colombia")
// Acciones:
//   GET  (Meta)                          -> verificación del webhook
//   POST (Meta)                          -> mensajes entrantes / estados
//   POST ?action=store_token             -> guarda el token del sistema (se valida con Meta)
//   POST ?action=send_pending (x-hook-token) -> manda la confirmación a pedidos nuevos (lo llama pg_cron)
//   POST ?action=send_test&to=57...  (x-hook-token) -> prueba
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const APP_ID = "3035049153518327";
const G = "https://graph.facebook.com/v21.0";
const TEMPLATE = "confirmacion_pedido_v1";
const TEAM_WA = "304 144 3377";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hook-token",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

async function secrets(): Promise<Record<string, string>> {
  const { data } = await sb.from("app_secrets").select("name,value").in("name", ["WA_TOKEN", "WA_PHONE_ID", "WA_VERIFY_TOKEN", "MS_HOOK_TOKEN", "WA_AUTO_START", "WA_AUTO_ON"]);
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
  const r = await waSend(S, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { body: text } });
  await sb.from("wa_log").insert({ direction: "out", phone: to, order_id: orderId || null, kind: "text", text, payload: r });
  return r;
}

// ── Confirmación de pedido (plantilla aprobada por Meta) ──
async function sendConfirm(S: Record<string, string>, o: any) {
  const to = phone57(o.customer_phone);
  const first = String(o.customer_name || "").trim().split(/\s+/)[0] || "";
  const prods = (Array.isArray(o.products) ? o.products : [])
    .map((p: any) => (p.qty && p.qty > 1 ? p.qty + "× " : "") + p.name).join(", ");
  const total = "$" + Number(o.total_cop || 0).toLocaleString("es-CO");
  const addr = `${o.customer_address || "-"}, ${o.customer_city || "-"}`;
  const body = {
    messaging_product: "whatsapp", to, type: "template",
    template: {
      name: TEMPLATE, language: { code: "es" },
      components: [{
        type: "body",
        parameters: [first, prods, total, addr].map((t) => ({ type: "text", text: oneLine(t).slice(0, 900) })),
      }],
    },
  };
  const r = await waSend(S, body);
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

async function sendPending(S: Record<string, string>) {
  if (S.WA_AUTO_ON !== "1") return { ok: true, skipped: "apagado" };
  const h = bogotaHour();
  if (h < 8 || h >= 21) return { ok: true, skipped: "fuera de horario (8am-9pm)" };
  const since = S.WA_AUTO_START || new Date().toISOString();
  const { data: rows } = await sb.from("orders")
    .select("*")
    .eq("ms_status", "Por Confirmar")
    .is("confirm_msg_sent_at", null)
    .gte("created_at", since)
    .limit(20);
  const out: unknown[] = [];
  for (const o of rows || []) {
    if (o.payment_method === "addi" && o.addi_status === "APPROVED") continue; // ya pagado: no necesita confirmación
    if (phone57(o.customer_phone).length !== 12) continue;
    out.push({ id: o.id, r: await sendConfirm(S, o) });
  }
  return { ok: true, sent: out };
}

// ── Respuestas de las clientas ──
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

  // Pedido más reciente de esa clienta al que le mandamos la confirmación automática
  const last10 = from.slice(-10);
  const { data: list } = await sb.from("orders")
    .select("id,customer_name,notes,ms_status,confirm_reply,status")
    .ilike("customer_phone", "%" + last10)
    .eq("confirm_msg", "wa_auto")
    .order("created_at", { ascending: false })
    .limit(1);
  const o = list?.[0];
  await sb.from("wa_log").insert({ direction: "in", phone: from, order_id: o?.id || null, kind: m.type, text, payload: m });
  if (!o) {
    await sendText(S, from, `Hola 👋 Este número de Elixer Colombia es solo para confirmar pedidos. Para cualquier duda escríbenos a nuestro WhatsApp ${TEAM_WA} y con gusto te ayudamos 💛`);
    return;
  }
  const t = norm(text);
  const isYes = /^(si|sii+|si,? lo recibo|lo recibo|confirmo|confirmado|claro|dale|listo|ok|okay)\b/.test(t) || t.includes("lo recibo");
  const isNo = /^(no\b|no puedo|cancel)/.test(t) || t.includes("no puedo recibir");
  const d = new Date().toLocaleString("es-CO", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: "America/Bogota" });

  if (isYes && o.ms_status === "Por Confirmar" && !o.confirm_reply) {
    await sb.from("orders").update({ confirm_reply: "si", confirm_reply_at: new Date().toISOString(), notes: (o.notes || "") + `\n[${d}] La clienta respondió "${text}" al WhatsApp automático.` }).eq("id", o.id);
    const r = await confirmInMastershop(S, o.id);
    if (r?.ok) {
      await sendText(S, from, "¡Gracias! 🙌 Tu pedido quedó confirmado. En un momento te llega el número de guía para que lo sigas. Recuerda tener el pago listo al recibir 💛", o.id);
    } else {
      await sb.from("orders").update({ ms_error: "No se pudo confirmar solo: " + JSON.stringify(r).slice(0, 500) }).eq("id", o.id);
      await sendText(S, from, "¡Gracias! 🙌 Recibimos tu confirmación. En breve te enviamos el número de guía 💛", o.id);
    }
    return;
  }
  if (isNo && !o.confirm_reply) {
    await sb.from("orders").update({ confirm_reply: "no", confirm_reply_at: new Date().toISOString(), notes: (o.notes || "") + `\n[${d}] La clienta respondió "${text}" (NO puede recibir). Revisar.` }).eq("id", o.id);
    await sendText(S, from, `Entendido, gracias por avisarnos 🙏 Si quieres cambiar algo de tu pedido (dirección, fecha o producto) escríbenos a ${TEAM_WA} y lo ajustamos.`, o.id);
    return;
  }
  // Cualquier otro mensaje: queda anotado en el CRM y se le indica el número del equipo
  await sb.from("orders").update({ notes: (o.notes || "") + `\n[${d}] Mensaje de la clienta al WhatsApp automático: "${text.slice(0, 300)}"` }).eq("id", o.id);
  if (!o.confirm_reply) {
    await sendText(S, from, `Gracias por escribirnos 💛 Para confirmar tu pedido toca el botón *SÍ, LO RECIBO*. Si tienes otra duda, escríbenos a ${TEAM_WA}.`, o.id);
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
    if (action === "send_test") {
      if (req.headers.get("x-hook-token") !== S.MS_HOOK_TOKEN) return json({ error: "no autorizado" }, 401);
      const b = await req.json().catch(() => ({}));
      if (b.order_id) {
        const { data: o } = await sb.from("orders").select("*").eq("id", b.order_id).single();
        const fake = { ...o, id: o.id, customer_phone: url.searchParams.get("to") || o.customer_phone, notes: o.notes };
        // prueba: no marca el pedido real
        const r = await waSend(S, {
          messaging_product: "whatsapp", to: phone57(fake.customer_phone), type: "template",
          template: { name: TEMPLATE, language: { code: "es" }, components: [{ type: "body", parameters: [String(o.customer_name).split(" ")[0], (o.products || []).map((p: any) => p.name).join(", "), "$" + Number(o.total_cop).toLocaleString("es-CO"), `${o.customer_address}, ${o.customer_city}`].map((t) => ({ type: "text", text: oneLine(t) })) }] },
        });
        return json(r);
      }
      return json(await sendText(S, phone57(url.searchParams.get("to") || ""), b.text || "Prueba"));
    }
    // Webhook de Meta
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
