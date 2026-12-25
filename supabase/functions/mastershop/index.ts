// Elixer CRM <-> Mastershop
// Acciones:
//   POST ?action=push&id=<uuid>      (trigger de la BD, header x-hook-token) -> crea el pedido en Mastershop
//   POST ?action=confirm&id=<uuid>   (CRM, usuario logueado)                 -> confirma en Mastershop (sale la guía)
//   POST ?action=cancel&id=<uuid>    (CRM, usuario logueado)                 -> cancela en Mastershop
//   POST ?action=webhook&k=<token>   (Mastershop)                            -> actualiza el CRM
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const MS = "https://prod.api.mastershop.com";
const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-hook-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, "Content-Type": "application/json" } });

let _secrets: Record<string, string> | null = null;
async function secret(name: string) {
  if (!_secrets) {
    const { data } = await sb.from("app_secrets").select("name,value").in("name", ["MASTERSHOP_API_KEY", "MS_HOOK_TOKEN"]);
    _secrets = Object.fromEntries((data || []).map((r: any) => [r.name, r.value]));
  }
  return _secrets![name];
}
async function ms(path: string, method: string, body?: unknown) {
  const r = await fetch(MS + path, {
    method,
    headers: { "ms-api-key": await secret("MASTERSHOP_API_KEY"), "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text();
  let j: any; try { j = JSON.parse(t); } catch { j = { raw: t }; }
  return { ok: r.ok, status: r.status, data: j };
}

// ── Productos de Mastershop ──
const P = {
  AMINO: { sku: "AMINO500", id_product: 97337, id_variant: 212590, name: "Bomba De Aminoácidos Elixer 500 gr" },
  SHAMPOO: { sku: "SHAMPOO500", id_product: 97338, id_variant: 212591, name: "Shampoo De Frutas Elixer 500 gr" },
  FRUTAS: { sku: "FRUTAS500", id_product: 97127, id_variant: 211623, name: "Bomba de Frutas Elixer 500 GR." },
  GORRO_T: { sku: "GORROTERMICO", id_product: 97334, id_variant: 212587, name: "Gorro Termico Electrico" },
  GORRO_S: { sku: "GORROSATIN", id_product: 97788, id_variant: 0, name: "Gorro Satin" },
  PROT200: { sku: "PROT200", id_product: 280864, id_variant: 0, name: "Proteína Capilar Elixer 200 gr" },
};
type Item = { p: typeof P[keyof typeof P]; quantity: number; price: number };
const norm = (s: string) => (s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

// Mastershop no acepta productos a 0 pesos: el "regalo" va a 1.000 pesos y se descuenta del producto principal.
const GIFT = 1000;
// Convierte una línea del CRM en ítems de Mastershop. Devuelve null si no la reconoce.
function mapLine(name: string, price: number, qty: number): Item[] | null {
  const n = norm(name);
  const q = qty || 1;
  const has = (...w: string[]) => w.some((x) => n.includes(x));
  if (has("gorro")) {
    if (has("satin", "saten")) return [{ p: P.GORRO_S, quantity: q, price }];
    return [{ p: P.GORRO_T, quantity: q, price }];
  }
  if (has("200")) return [{ p: P.PROT200, quantity: q, price }];
  if (has("kit magico", "kit mágico") || (has("frutas") && has("proteina", "aminoacido"))) {
    // Proteína + Bomba de Frutas + Shampoo de regalo (157.000 = 79.000 + 78.000 + 0)
    const amino = Math.min(79000, price - 2 * GIFT);
    return [
      { p: P.AMINO, quantity: q, price: amino },
      { p: P.FRUTAS, quantity: q, price: price - amino - GIFT },
      { p: P.SHAMPOO, quantity: q, price: GIFT },
    ];
  }
  if (has("2 proteinas", "2 aminoacidos", "super promo", "dos proteinas")) {
    // 2 Proteínas + Shampoo gratis
    const unit = Math.floor((price - GIFT) / 2);
    return [
      { p: P.AMINO, quantity: 2 * q, price: unit },
      { p: P.SHAMPOO, quantity: q, price: price - unit * 2 },
    ];
  }
  if ((has("proteina", "aminoacido", "ritual")) && has("shampoo", "ritual")) {
    // Proteína + Shampoo (rutina completa / Kit Ritual)
    return [
      { p: P.AMINO, quantity: q, price: Math.min(79000, price - GIFT) },
      { p: P.SHAMPOO, quantity: q, price: price - Math.min(79000, price - GIFT) },
    ];
  }
  if (has("frutas", "bomba de fruta")) {
    if (has("shampoo")) return null; // combinaciones raras: revisar a mano
    return [{ p: P.FRUTAS, quantity: q, price }];
  }
  if (has("proteina", "aminoacido")) return [{ p: P.AMINO, quantity: q, price }];
  if (has("shampoo")) return [{ p: P.SHAMPOO, quantity: q, price }];
  return null;
}

// ── Departamentos de Colombia ──
const DEPTOS: Record<string, string> = {
  amazonas: "Amazonas", antioquia: "Antioquia", arauca: "Arauca", atlantico: "Atlántico", bolivar: "Bolívar",
  boyaca: "Boyacá", caldas: "Caldas", caqueta: "Caquetá", casanare: "Casanare", cauca: "Cauca", cesar: "Cesar",
  choco: "Chocó", cordoba: "Córdoba", cundinamarca: "Cundinamarca", guainia: "Guainía", guaviare: "Guaviare",
  huila: "Huila", "la guajira": "La Guajira", guajira: "La Guajira", magdalena: "Magdalena", meta: "Meta",
  narino: "Nariño", "norte de santander": "Norte de Santander", putumayo: "Putumayo", quindio: "Quindío",
  risaralda: "Risaralda", "san andres": "San Andrés y Providencia", santander: "Santander", sucre: "Sucre",
  tolima: "Tolima", "valle del cauca": "Valle del Cauca", valle: "Valle del Cauca", vaupes: "Vaupés", vichada: "Vichada",
};
const CIUDADES: Record<string, [string, string]> = {
  bogota: ["Bogotá", "Cundinamarca"], "bogota dc": ["Bogotá", "Cundinamarca"], "bogota d.c.": ["Bogotá", "Cundinamarca"],
  medellin: ["Medellín", "Antioquia"], cali: ["Cali", "Valle del Cauca"], barranquilla: ["Barranquilla", "Atlántico"],
  cartagena: ["Cartagena", "Bolívar"], bucaramanga: ["Bucaramanga", "Santander"], cucuta: ["Cúcuta", "Norte de Santander"],
  pereira: ["Pereira", "Risaralda"], manizales: ["Manizales", "Caldas"], ibague: ["Ibagué", "Tolima"],
  villavicencio: ["Villavicencio", "Meta"], "santa marta": ["Santa Marta", "Magdalena"], pasto: ["Pasto", "Nariño"],
  monteria: ["Montería", "Córdoba"], neiva: ["Neiva", "Huila"], armenia: ["Armenia", "Quindío"], popayan: ["Popayán", "Cauca"],
  valledupar: ["Valledupar", "Cesar"], sincelejo: ["Sincelejo", "Sucre"], tunja: ["Tunja", "Boyacá"],
  bello: ["Bello", "Antioquia"], envigado: ["Envigado", "Antioquia"], itagui: ["Itagüí", "Antioquia"],
  soacha: ["Soacha", "Cundinamarca"], soledad: ["Soledad", "Atlántico"], palmira: ["Palmira", "Valle del Cauca"],
  madrid: ["Madrid", "Cundinamarca"], madridl: ["Madrid", "Cundinamarca"],
};
const titleCase = (s: string) => s.toLowerCase().replace(/(^|\s)\S/g, (m) => m.toUpperCase());
function parseCity(raw: string): { city: string; state: string } {
  const parts = (raw || "").split(",").map((x) => x.trim()).filter(Boolean);
  const cityRaw = parts[0] || "";
  const stRaw = parts.slice(1).join(" ") || "";
  const known = CIUDADES[norm(cityRaw).replace(/\s+/g, " ")];
  let state = DEPTOS[norm(stRaw).replace(/\s+/g, " ").replace(/^departamento de /, "")] || "";
  if (!state && /bogota/.test(norm(stRaw))) state = "Cundinamarca";
  if (known) return { city: known[0], state: state || known[1] };
  return { city: titleCase(cityRaw), state: state || titleCase(stRaw) };
}
function phone10(p: string) {
  let d = String(p || "").replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("57")) d = d.slice(2);
  return d;
}

async function pushOrder(id: string, testOrder?: any) {
  const isTest = !!testOrder;
  let o: any = testOrder;
  if (!isTest) {
    const r0 = await sb.from("orders").select("*").eq("id", id).single();
    if (r0.error || !r0.data) return { ok: false, error: "pedido no encontrado" };
    o = r0.data;
  }
  if (o.ms_order_id) return { ok: true, skipped: "ya estaba en Mastershop", ms_order_id: o.ms_order_id };
  if (["anulado", "cancelado"].includes(o.status)) return { ok: true, skipped: "anulado" };

  const items: Item[] = [];
  for (const l of (o.products || [])) {
    if ((Number(l.price) || 0) <= 0) continue; // regalos a 0 (p. ej. gorro de regalo) no se suben
    const m = mapLine(l.name, Number(l.price) || 0, Number(l.qty) || 1);
    if (!m) {
      const err = "Producto no reconocido: " + l.name;
      if (!isTest) await sb.from("orders").update({ ms_error: err }).eq("id", id);
      return { ok: false, error: err };
    }
    items.push(...m);
  }
  const total = items.reduce((a, i) => a + i.price * i.quantity, 0);
  if (total !== Number(o.total_cop)) {
    const err = `El total no cuadra (${total} vs ${o.total_cop})`;
    if (!isTest) await sb.from("orders").update({ ms_error: err }).eq("id", id);
    return { ok: false, error: err };
  }
  const { city, state } = parseCity(o.customer_city);
  const nameParts = String(o.customer_name || "").trim().split(/\s+/);
  const first = titleCase(nameParts[0] || "Cliente");
  const last = titleCase(nameParts.slice(1).join(" ") || "Cliente");
  const tel = phone10(o.customer_phone);
  const ref = String(o.notes || "").replace(/\[[^\]]*\]/g, " ").split("\n")[0].replace(/\s+/g, " ").trim().slice(0, 120);
  const clean = (t: string) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\p{L}\p{N}\s#\-.,]/gu, " ").replace(/\s+/g, " ").trim();
  const paidAddi = o.payment_method === "addi" && o.addi_status === "APPROVED";
  const addr = {
    zip: "000000", country: "CO", city, state, district: "No indicado", company: "Elixer",
    address1: clean(String(o.customer_address || "")), address2: clean(ref),
    full_name: `${first} ${last}`, first_name: first, last_name: last, phone: "+57" + tel,
  };
  const body = {
    id_order: "crm-" + String(o.id).replace(/[^a-zA-Z0-9-]/g, ""),
    shipping_address: addr, billing_address: addr,
    order_transaction: { total, currency: "COP", payment_method: paidAddi ? "pia" : "cod", payment_gateway: paidAddi ? "addi" : "contraentrega" },
    customer: { full_name: `${first} ${last}`, first_name: first, last_name: last, phone: tel, email: o.customer_email || null, documentType: null, documentNumber: null, tags: [] },
    order_items: items.map((i) => ({ id_product: i.p.id_product, id_variant: i.p.id_variant || null, quantity: i.quantity, sku: i.p.sku, name: i.p.name, weight: 1, price: i.price })),
    additional_charge: [],
    notes: ref ? [ref] : [],
    tags: ["CRM"],
  };
  const r = await ms("/api/orders", "POST", body);
  const msId = r.data?.idOrder || r.data?.data?.idOrder || r.data?.id_order || r.data?.data?.id_order || null;
  if (!r.ok || !msId) {
    const err = "Mastershop " + r.status + ": " + JSON.stringify(r.data).slice(0, 1500);
    if (!isTest) await sb.from("orders").update({ ms_error: err }).eq("id", id);
    return { ok: false, error: err, sent: body };
  }
  if (isTest) return { ok: true, test: true, ms_order_id: msId, sent: body, resp: r.data };
  await sb.from("orders").update({
    ms_order_id: msId, ms_status: "Por Confirmar", ms_error: null, ms_synced_at: new Date().toISOString(),
    notes: (o.notes || "") + `\n[auto] Subido a Mastershop: pedido ${msId}${paidAddi ? " (pago anticipado Addi)" : ""}.`,
  }).eq("id", id);
  if (paidAddi) await ms(`/api/orders/${msId}`, "PUT", { idStatus: 2 });
  return { ok: true, ms_order_id: msId };
}

async function setStatus(id: string, idStatus: 2 | 9) {
  const { data: o } = await sb.from("orders").select("id,ms_order_id,notes").eq("id", id).single();
  if (!o?.ms_order_id) return { ok: false, error: "Este pedido todavía no está en Mastershop" };
  const r = await ms(`/api/orders/${o.ms_order_id}`, "PUT", { idStatus });
  if (!r.ok && r.status === 409 && idStatus === 2) {
    // Ya no es editable: casi siempre es porque ya quedó confirmado (doble clic) y Mastershop generó la guía.
    const g = await ms(`/api/orders?idOrder=${o.ms_order_id}`, "GET");
    const st = Number(g.data?.idStatus || 0);
    if (st >= 2 && st !== 9) {
      const guide = g.data?.orderLogistics?.carrierTracking?.guide || null;
      const upd2: Record<string, unknown> = { ms_synced_at: new Date().toISOString(), ms_status: STATUS_NAME[st] || g.data?.statusName, status: CRM_STATUS[st] || "confirmado" };
      if (guide) { upd2.tracking_code = String(guide); upd2.tracking_url = g.data?.orderLogistics?.carrierTracking?.orderTracking || null; }
      await sb.from("orders").update(upd2).eq("id", id);
      return { ok: true, already: true };
    }
  }
  if (!r.ok) return { ok: false, error: "Mastershop " + r.status + ": " + JSON.stringify(r.data).slice(0, 1500) };
  const upd: Record<string, unknown> = { ms_synced_at: new Date().toISOString(), ms_status: idStatus === 2 ? "Pendiente" : "Cancelada" };
  upd.status = idStatus === 9 ? "anulado" : "confirmado";
  upd.notes = (o.notes || "") + (idStatus === 2 ? "\n[auto] Confirmado en Mastershop." : "\n[auto] Cancelado en Mastershop desde el CRM.");
  await sb.from("orders").update(upd).eq("id", id);
  return { ok: true };
}

const STATUS_NAME: Record<number, string> = { 1: "Por Confirmar", 2: "Pendiente", 3: "Por Alistar", 4: "Por Recolectar", 5: "Recolectada", 6: "En tránsito", 7: "Novedad", 8: "Entregada", 9: "Cancelada", 10: "Devuelta", 11: "Reclamaciones" };
// Estado del CRM según Mastershop (Mastershop manda). "pendiente" del CRM = por confirmar.
const CRM_STATUS: Record<number, string> = { 1: "pendiente", 2: "confirmado", 3: "confirmado", 4: "por_recoger", 5: "en_transito", 6: "en_transito", 7: "novedad", 8: "entregado", 9: "anulado", 10: "devolucion", 11: "novedad" };
const FINAL = new Set(["entregado", "devolucion", "anulado"]);

async function webhook(payload: any) {
  const b = payload?.body || payload || {};
  const msId = Number(b.id_order || b.idOrder || 0) || null;
  const event = String(payload?.eventName || "");
  await sb.from("ms_webhook_log").insert({ event, ms_order_id: msId, payload });
  if (!msId) return { ok: true, ignored: "sin id_order" };
  const { data: o } = await sb.from("orders").select("id,status,notes,tracking_code").eq("ms_order_id", msId).maybeSingle();
  if (!o) return { ok: true, ignored: "pedido no está en el CRM" };
  const idStatus = Number(b.id_status) || null;
  const upd: Record<string, unknown> = { ms_synced_at: new Date().toISOString() };
  const lines: string[] = [];
  if (idStatus && STATUS_NAME[idStatus]) {
    upd.ms_status = STATUS_NAME[idStatus];
    const next = CRM_STATUS[idStatus];
    if (next) upd.status = next;
  }
  const lg = b.order_logistics;
  if (lg?.carrier_tracking_code && lg.carrier_tracking_code !== o.tracking_code) {
    upd.tracking_code = String(lg.carrier_tracking_code);
    upd.tracking_url = lg.url_tracking || `https://rastreo.notificacionespedidos.com/g/${lg.carrier_tracking_code}`;
    lines.push(`Guía ${lg.carrier_name || ""} ${lg.carrier_tracking_code}`.replace(/\s+/g, " "));
  }
  const cs = b.carrier_status_info?.carrier_status;
  if (cs) { upd.carrier_status = cs; lines.push("Transportadora: " + cs); }
  const nv = b.carrier_novelty;
  if (nv?.description) {
    lines.push("NOVEDAD: " + nv.description + (nv.note ? " — " + nv.note : ""));
    // Novedad de la transportadora: marcar para revisar (si el pedido no está ya cerrado)
    if (!FINAL.has(String(upd.status || o.status))) upd.status = "novedad";
  }
  if (lines.length) {
    const d = new Date().toLocaleDateString("es-CO", { day: "numeric", month: "short", timeZone: "America/Bogota" });
    upd.notes = (o.notes || "") + `\n[${d}] ` + lines.join(" · ");
  }
  await sb.from("orders").update(upd).eq("id", o.id);
  return { ok: true };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  const action = url.searchParams.get("action");
  const id = url.searchParams.get("id") || "";
  try {
    if (action === "webhook") {
      if (url.searchParams.get("k") !== await secret("MS_HOOK_TOKEN")) return json({ error: "no autorizado" }, 401);
      const payload = await req.json().catch(() => ({}));
      return json(await webhook(payload));
    }
    if (action === "push") {
      if (req.headers.get("x-hook-token") !== await secret("MS_HOOK_TOKEN")) return json({ error: "no autorizado" }, 401);
      return json(await pushOrder(id));
    }
    if (action === "test") {
      if (req.headers.get("x-hook-token") !== await secret("MS_HOOK_TOKEN")) return json({ error: "no autorizado" }, 401);
      return json(await pushOrder("", await req.json()));
    }
    if (action === "resync") {
      // Pone el estado del CRM igual al de Mastershop para todos los pedidos abiertos
      if (req.headers.get("x-hook-token") !== await secret("MS_HOOK_TOKEN")) return json({ error: "no autorizado" }, 401);
      const { data: rows } = await sb.from("orders").select("id,status,ms_order_id,tracking_code").not("ms_order_id", "is", null).not("status", "in", "(entregado,devolucion,anulado)");
      const out: unknown[] = [];
      for (const o of rows || []) {
        const g = await ms(`/api/orders?idOrder=${o.ms_order_id}`, "GET");
        const st = Number(g.data?.idStatus || 0);
        if (!st) { out.push({ id: o.id, error: g.status }); continue; }
        const upd: Record<string, unknown> = { ms_status: STATUS_NAME[st] || g.data?.statusName, ms_synced_at: new Date().toISOString() };
        if (CRM_STATUS[st]) upd.status = CRM_STATUS[st];
        const guide = g.data?.orderLogistics?.carrierTracking?.guide;
        if (guide && !o.tracking_code) { upd.tracking_code = String(guide); upd.tracking_url = g.data?.orderLogistics?.carrierTracking?.orderTracking || null; }
        await sb.from("orders").update(upd).eq("id", o.id);
        out.push({ id: o.id, ms: st, crm: upd.status, name: g.data?.statusName });
      }
      return json({ ok: true, out });
    }
    if (action === "confirm_hook") {
      // Confirmación automática cuando la clienta responde "SÍ, LO RECIBO" al WhatsApp automático
      if (req.headers.get("x-hook-token") !== await secret("MS_HOOK_TOKEN")) return json({ error: "no autorizado" }, 401);
      return json(await setStatus(id, 2));
    }
    if (action === "testcancel") {
      if (req.headers.get("x-hook-token") !== await secret("MS_HOOK_TOKEN")) return json({ error: "no autorizado" }, 401);
      const r = await ms(`/api/orders/${id}`, "PUT", { idStatus: 9 });
      return json(r);
    }
    // Acciones del CRM: requieren sesión iniciada en el CRM
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: u } = await sb.auth.getUser(token);
    if (!u?.user) return json({ error: "Inicia sesión en el CRM" }, 401);
    if (action === "retry") return json(await pushOrder(id));
    if (action === "confirm") return json(await setStatus(id, 2));
    if (action === "cancel") return json(await setStatus(id, 9));
    return json({ error: "acción desconocida" }, 400);
  } catch (e) {
    return json({ error: String(e) }, 500);
  }
});
