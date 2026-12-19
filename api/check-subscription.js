// api/check-subscription.js
// Dado un email, consulta directamente a Stripe qué acceso tiene:
// - premium: suscripción activa (todo, incluidas novedades futuras)
// - accesoCompleto: pago único de "Acceso completo" (los recorridos de hoy)
// - recorridosComprados: lista de IDs comprados sueltos o en pack
//   (por ejemplo "retencion-liquidos" o "pack-mujer")
//
// No usamos base de datos propia: Stripe ya es la fuente de verdad.
// Identificamos qué se compró gracias al "client_reference_id" que la app
// añade a la URL del enlace de pago antes de redirigir.
//
// Diciembre 2026: ahora se buscan las compras por el email del pago, en
// todas las fichas de cliente de Stripe con ese email. Antes solo se miraba
// la ficha más reciente, y quien compraba dos veces podía perder la primera
// compra.

import Stripe from "stripe";

const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);

// Emails con acceso total sin pasar por Stripe (cuentas de administración:
// Bea y su hermana). Añade aquí cualquier otro email que necesite el mismo
// bypass en el futuro.
const ADMIN_EMAILS = ["delabrusse@hotmail.com", "melonandco@hotmail.com"];

const esCompraValida = (s) =>
  s.payment_status === "paid" && s.mode === "payment" && s.client_reference_id;

export default async function handler(req, res) {
  const emailBruto = req.method === "POST" ? (req.body || {}).email : req.query.email;

  if (!emailBruto || !emailBruto.includes("@")) {
    return res.status(400).json({ error: "Email no válido" });
  }
  const email = emailBruto.trim();

  // Bypass de administración: acceso total, sin consultar Stripe.
  if (ADMIN_EMAILS.includes(email.toLowerCase())) {
    return res.status(200).json({ premium: true, accesoCompleto: true, recorridosComprados: [] });
  }

  try {
    const referencias = new Set();
    let premium = false;

    // 1. Compras hechas con ese email (aunque Stripe no creara ficha de cliente)
    for await (const s of stripe.checkout.sessions.list({ customer_details: { email }, limit: 100 })) {
      if (esCompraValida(s)) referencias.add(s.client_reference_id);
    }

    // 2. Todas las fichas de cliente con ese email: suscripciones y compras
    for await (const c of stripe.customers.list({ email, limit: 100 })) {
      if (!premium) {
        const subs = await stripe.subscriptions.list({ customer: c.id, status: "active", limit: 1 });
        if (subs.data.length > 0) premium = true;
      }
      for await (const s of stripe.checkout.sessions.list({ customer: c.id, limit: 100 })) {
        if (esCompraValida(s)) referencias.add(s.client_reference_id);
      }
    }

    const accesoCompleto = referencias.has("acceso-completo");
    referencias.delete("acceso-completo");
    const recorridosComprados = [...referencias];

    return res.status(200).json({ premium, accesoCompleto, recorridosComprados });
  } catch (err) {
    console.error("Error comprobando compras:", err.message);
    return res.status(500).json({ error: "No se pudo comprobar la compra" });
  }
}
