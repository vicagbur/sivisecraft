// ============================================================================
// SIVISECRAFT — Cloudflare Worker Hardened (Static Assets + Stripe Checkout API)
// Ruta: POST /api/checkout
// Seguridad:
//   - Validación autoritativa de precios y envíos en servidor (Anti-Tampering)
//   - Validación estricta de Origin / CORS y URLs de retorno (Anti Open-Redirect)
//   - Cabeceras HTTP de seguridad (HSTS, X-Frame-Options, nosniff, Referrer-Policy)
//   - Validación de cantidades y sanitización de errores en producción
// ============================================================================

const ALLOWED_ORIGINS = new Set([
    "https://www.sivisecraft.es",
    "https://sivisecraft.es",
    "https://www.espaciosintra.es",
    "https://espaciosintra.es",
    "https://www.sivisestudio.es",
    "https://sivisestudio.es",
    "http://localhost:8787",
    "http://127.0.0.1:8787",
    "http://localhost:8080",
    "http://127.0.0.1:8080",
    "http://localhost:8896",
    "http://127.0.0.1:8896"
]);

const FREE_SHIPPING_THRESHOLD_CENTS = 4500; // 45,00 €

// Catálogo autoritativo de precios en céntimos (EUR) — sincronizado con web/data.js
const AUTHORITATIVE_CATALOG = {
    exp_tinytan_7: {
        name: "Expositor Colección Tiny Tan McDonald's (7 Figuras)",
        baseCents: 1600,
        resolveVariantCents: (meta) => {
            const m = String(meta || "").toLowerCase();
            if (m.includes("pack ahorro 2") || m.includes("28,00") || m.includes("32,00") || m.includes("pack x2") || m.includes("2-stand")) return 2800;
            return 1600;
        }
    },
    exp_dragon_ball: { name: "Expositor Dragon Ball Burger King con Luz LED", baseCents: 1600 },
    exp_mandalorian: { name: "Expositor The Mandalorian & Grogu (Star Wars)", baseCents: 2000 },
    exp_stranger_things: { name: "Expositor Stranger Things 'Welcome to Hawkins' McDonald's", baseCents: 2250 },
    exp_stranger_palace: { name: "Expositor Máquina Recreativa Stranger Things 'Palace Arcade' (6 Figuras)", baseCents: 2200 },
    exp_stitch: { name: "Expositor Stitch Burger King", baseCents: 1500 },
    adviento_derpy: {
        name: "Calendario de Adviento / Joyero Derpy (K-Pop Demon Hunters)",
        baseCents: 4000,
        resolveVariantCents: (meta) => {
            const m = String(meta || "").toLowerCase();
            if (m.includes("24 sorpresas") || m.includes("45,00")) return 4500;
            return 4000;
        }
    },
    exp_mariokart: { name: "Expositor Colección Completa Mario Kart McDonald's (10 Coches)", baseCents: 1600 },
    exp_friends: { name: "Expositor Muñecos de Friends McDonald's (Puerta de Mónica)", baseCents: 2000 },
    exp_minecraft: { name: "Expositor Colección Minecraft McDonald's (6 Figuras)", baseCents: 1500 },
    exp_miercoles: { name: "Expositor Miércoles (Wednesday Addams • Ataúd Nevermore)", baseCents: 1800 },
    exp_tinytan_ind: { name: "Expositor Individual Tiny Tan BTS McDonald's", baseCents: 600 },
    lampara_meninas: { name: "Lámpara Litofanía 'Las Meninas' de Velázquez (25x25 cm LED)", baseCents: 4000 },
    reloj_toystory: { name: "Reloj de Pared Inspirado en Toy Story (Habitación de Andy)", baseCents: 1800 }
};

function getSecurityHeaders(corsOrigin) {
    const headers = {
        "Strict-Transport-Security": "max-age=31536000; includeSubDomains; preload",
        "X-Content-Type-Options": "nosniff",
        "X-Frame-Options": "DENY",
        "Referrer-Policy": "strict-origin-when-cross-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=()"
    };
    if (corsOrigin) {
        headers["Access-Control-Allow-Origin"] = corsOrigin;
        headers["Vary"] = "Origin";
    }
    return headers;
}

function resolveAllowedOrigin(request) {
    const origin = request.headers.get("Origin");
    if (!origin) return null;
    if (ALLOWED_ORIGINS.has(origin) || origin.endsWith(".workers.dev") || origin.endsWith(".pages.dev")) {
        return origin;
    }
    return null;
}

function resolveSafeBaseUrl(request) {
    const reqOrigin = new URL(request.url).origin;
    if (ALLOWED_ORIGINS.has(reqOrigin) || reqOrigin.endsWith(".workers.dev") || reqOrigin.endsWith(".pages.dev")) {
        return reqOrigin;
    }
    return "https://www.sivisecraft.es";
}

const COUNTRY_TO_TIER = {
    ES: "espana",
    DE: "ue", AT: "ue", BE: "ue", DK: "ue", FR: "ue", GR: "ue", IE: "ue",
    IT: "ue", LU: "ue", NL: "ue", PL: "ue", PT: "ue", CZ: "ue", RO: "ue",
    SE: "ue", EU_OTHER: "ue",
    FI: "finlandia",
    US: "usa",
    CA: "usa",
    MX: "mexico",
    AU: "australia",
    PY: "paraguay",
    LATAM_OTHER: "paraguay"
};

function resolveShippingCents(shippingTierLabel, subtotalCents, shippingTierId, countryCode) {
    const code = String(countryCode || "").toUpperCase();
    const mappedTier = COUNTRY_TO_TIER[code] || "";
    const id = (mappedTier || String(shippingTierId || "")).toLowerCase();
    const label = String(shippingTierLabel || "").toLowerCase();

    // Paraguay / LATAM (60,00 €)
    if (id === "paraguay" || (!mappedTier && (label.includes("paraguay") || label.includes("latam")))) {
        return { cents: 6000, label: "🇵🇾 Paraguay / LATAM Certificado (60,00 €)", tierId: "paraguay" };
    }
    // USA (25,00 €)
    if (id === "usa" || (!mappedTier && (label.includes("estados unidos") || label.includes("usa") || label.includes("usps")))) {
        return { cents: 2500, label: "🇺🇸 Estados Unidos (USA) Tracked (25,00 €)", tierId: "usa" };
    }
    // México (25,00 €)
    if (id === "mexico" || (!mappedTier && (label.includes("méxico") || label.includes("mexico")))) {
        return { cents: 2500, label: "🇲🇽 México Internacional Certificado (25,00 €)", tierId: "mexico" };
    }
    // Australia (25,00 €)
    if (id === "australia" || (!mappedTier && label.includes("australia"))) {
        return { cents: 2500, label: "🇦🇺 Australia Tracked Shipping (25,00 €)", tierId: "australia" };
    }
    // Finlandia (20,00 €)
    if (id === "finlandia" || (!mappedTier && (label.includes("finlandia") || label.includes("finland")))) {
        return { cents: 2000, label: "🇫🇮 Finlandia Certificado (20,00 €)", tierId: "finlandia" };
    }
    // Unión Europea (15,00 €, Gratis > 90 €)
    if (id === "ue" || (!mappedTier && (label.includes("unión europea") || label.includes("europe") || label.includes("ue") || label.includes("eu")))) {
        if (subtotalCents >= 9000) {
            return { cents: 0, label: "🇪🇺 Unión Europea Certificado (GRATIS >90€)", tierId: "ue" };
        }
        return { cents: 1500, label: "🇪🇺 Unión Europea Certificado (15,00 €)", tierId: "ue" };
    }
    // España a Domicilio con Correos (6,00 €, Gratis > 45 €)
    if (subtotalCents >= FREE_SHIPPING_THRESHOLD_CENTS) {
        return { cents: 0, label: "🚚 Envío a Domicilio con Correos (GRATIS >45€)", tierId: "espana" };
    }
    return { cents: 600, label: "🚚 Envío a Domicilio con Correos (España)", tierId: "espana" };
}

function lookupCatalogProduct(item) {
    if (item?.id && AUTHORITATIVE_CATALOG[item.id]) {
        return AUTHORITATIVE_CATALOG[item.id];
    }
    // Fallback por nombre exacto si algún cliente antiguo no envía id
    const targetName = String(item?.name || "").trim().toLowerCase();
    for (const prod of Object.values(AUTHORITATIVE_CATALOG)) {
        if (prod.name.toLowerCase() === targetName) return prod;
    }
    return null;
}

export default {
    async fetch(request, env, ctx) {
        const url = new URL(request.url);
        const corsOrigin = resolveAllowedOrigin(request);

        // Atajo directo a /admin -> sirve admin.html con cabeceras de noindex y no-store
        if (url.pathname === "/admin" || url.pathname === "/admin.html") {
            const assetReq = new Request(new URL("/admin.html", request.url), request);
            const assetResp = await env.ASSETS.fetch(assetReq);
            const hardenedResp = new Response(assetResp.body, assetResp);
            const secHeaders = getSecurityHeaders(null);
            Object.entries(secHeaders).forEach(([k, v]) => hardenedResp.headers.set(k, v));
            hardenedResp.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
            hardenedResp.headers.set("X-Robots-Tag", "noindex, nofollow");
            return hardenedResp;
        }

        // Endpoint de Telemetría sin cookies (Holding Analytics)
        if (url.pathname === "/api/telemetry") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleTelemetry(request, env, corsOrigin);
        }

        // Endpoint de Eventos y Embudo (Holding Analytics)
        if (url.pathname === "/api/events") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleEvents(request, env, corsOrigin);
        }

        // Panel de Control / Stats JSON (Protegido por ADMIN_KEY)
        if (url.pathname === "/api/admin/stats") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            return handleAdminStats(request, env, url, corsOrigin);
        }

        // Actualizar estado de un pedido desde /admin (Protegido por ADMIN_KEY)
        if (url.pathname === "/api/admin/order-status") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleAdminOrderStatus(request, env, url, corsOrigin);
        }

        // Probar canales de notificación (ntfy + Resend) desde /admin
        if (url.pathname === "/api/admin/test-notifications") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleAdminTestNotifications(request, env, url, corsOrigin);
        }

        // Validación pública de códigos de descuento en el carrito/checkout
        if (url.pathname === "/api/coupons/validate") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleValidateCoupon(request, env, corsOrigin);
        }

        // Gestión administrativa de códigos de descuento (Protegido por ADMIN_KEY)
        if (url.pathname === "/api/admin/coupons") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleAdminCoupons(request, env, url, corsOrigin);
        }

        // Registro de pedidos directos (Bizum) + Notificaciones automáticas
        if (url.pathname === "/api/orders") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);
            if (request.method !== "POST") return methodNotAllowed(corsOrigin);
            return handleCreateOrder(request, env, ctx, corsOrigin);
        }

        // Webhook oficial de Stripe (confirmación automática de pagos + correos/push)
        if (url.pathname === "/api/stripe-webhook") {
            if (request.method !== "POST") return methodNotAllowed(null);
            return handleStripeWebhook(request, env, ctx);
        }

        // API Endpoint para Stripe Checkout
        if (url.pathname === "/api/checkout") {
            if (request.method === "OPTIONS") return handleOptions(corsOrigin);

            if (request.method !== "POST") return methodNotAllowed(corsOrigin);

            return handleCheckout(request, env, ctx, corsOrigin);
        }

        // Servir archivos estáticos desde ./web añadiendo cabeceras de seguridad
        const assetResp = await env.ASSETS.fetch(request);
        const hardenedResp = new Response(assetResp.body, assetResp);
        const secHeaders = getSecurityHeaders(null);
        Object.entries(secHeaders).forEach(([k, v]) => hardenedResp.headers.set(k, v));

        // Si es la página de admin, asegurar noindex y no-store
        if (url.pathname.includes("admin")) {
            hardenedResp.headers.set("Cache-Control", "no-store, no-cache, must-revalidate");
            hardenedResp.headers.set("X-Robots-Tag", "noindex, nofollow");
        }

        return hardenedResp;
    }
};

function handleOptions(corsOrigin) {
    return new Response(null, {
        status: 204,
        headers: {
            ...getSecurityHeaders(corsOrigin),
            "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type, X-Admin-Key"
        }
    });
}

function methodNotAllowed(corsOrigin) {
    return new Response(JSON.stringify({ error: "Method not allowed" }), {
        status: 405,
        headers: { "Content-Type": "application/json", ...getSecurityHeaders(corsOrigin) }
    });
}

async function handleCheckout(request, env, ctx, corsOrigin) {
    const jsonHeaders = { "Content-Type": "application/json", ...getSecurityHeaders(corsOrigin) };

    try {
        const stripeSecretKey = env.STRIPE_SECRET_KEY;
        if (!stripeSecretKey) {
            return new Response(
                JSON.stringify({
                    error: "STRIPE_NOT_CONFIGURED",
                    message: "Pasarela de pago temporalmente no disponible."
                }),
                { status: 503, headers: jsonHeaders }
            );
        }

        const body = await request.json();
        const {
            orderId,
            customer,
            countryCode,
            shippingTierLabel,
            shippingTierId,
            discountCode,
            items
        } = body || {};

        if (!items || !Array.isArray(items) || items.length === 0 || items.length > 30) {
            return new Response(
                JSON.stringify({ error: "INVALID_CART", message: "Carrito vacío o inválido." }),
                { status: 400, headers: jsonHeaders }
            );
        }

        // Validación autoritativa de cada artículo contra el catálogo del servidor
        const verifiedItems = [];
        let subtotalCents = 0;

        for (const item of items) {
            const product = lookupCatalogProduct(item);
            if (!product) {
                return new Response(
                    JSON.stringify({ error: "UNKNOWN_PRODUCT", message: "Uno de los artículos del carrito no existe en el catálogo oficial." }),
                    { status: 400, headers: jsonHeaders }
                );
            }

            const qty = Number(item.qty);
            if (!Number.isInteger(qty) || qty < 1 || qty > 25) {
                return new Response(
                    JSON.stringify({ error: "INVALID_QUANTITY", message: "Cantidad de producto no válida (1 a 25 uds)." }),
                    { status: 400, headers: jsonHeaders }
                );
            }

            const unitAmountCents = product.resolveVariantCents
                ? product.resolveVariantCents(item.meta)
                : product.baseCents;

            subtotalCents += unitAmountCents * qty;
            verifiedItems.push({
                name: product.name,
                meta: String(item.meta || "").slice(0, 200),
                qty,
                unitAmountCents
            });
        }

        const resolvedCountryCode = String(countryCode || customer?.countryCode || "ES").toUpperCase();
        // El envío gratis se evalúa SIEMPRE sobre el subtotal original SIN descuento (decisión comercial)
        const verifiedShipping = resolveShippingCents(shippingTierLabel, subtotalCents, shippingTierId, resolvedCountryCode);
        const safeBaseUrl = resolveSafeBaseUrl(request);
        const safeOrderId = await ensureUniqueOrderId(env, orderId);

        let couponEval = { applied: false, valid: true, code: "", discountCents: 0, label: "" };
        if (String(discountCode || "").trim()) {
            couponEval = await evaluateDiscountCode(env, discountCode, subtotalCents, verifiedShipping.cents, resolvedCountryCode);
            if (!couponEval.valid) {
                return new Response(
                    JSON.stringify({ error: couponEval.error, message: couponEval.message }),
                    { status: 400, headers: jsonHeaders }
                );
            }
        }
        const discountCents = couponEval.applied ? couponEval.discountCents : 0;
        const totalCents = Math.max(0, subtotalCents + verifiedShipping.cents - discountCents);

        if (totalCents < 50) {
            return new Response(
                JSON.stringify({
                    error: "MIN_STRIPE_AMOUNT",
                    message: "El total con descuento para pagar con tarjeta debe ser al menos 0,50 € (puedes usar Bizum)."
                }),
                { status: 400, headers: jsonHeaders }
            );
        }

        // Construir parámetros form-urlencoded para la API oficial de Stripe Checkout Sessions
        // Al omitir payment_method_types[], Stripe activa Dynamic Payment Methods (Tarjeta, Apple Pay, Google Pay, Bizum si está habilitado en Dashboard)
        const params = new URLSearchParams();
        params.append("mode", "payment");
        params.append("locale", "auto");
        params.append("client_reference_id", safeOrderId);
        params.append("success_url", `${safeBaseUrl}/index.html?pago=ok&order=${encodeURIComponent(safeOrderId)}`);
        params.append("cancel_url", `${safeBaseUrl}/catalogo.html?checkout=true`);

        if (customer?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(customer.email))) {
            params.append("customer_email", String(customer.email).trim().slice(0, 120));
        }

        const summaryItems = verifiedItems
            .map(i => `${i.qty}x ${i.name}${i.meta ? ` [${i.meta}]` : ""}`)
            .join(" | ")
            .slice(0, 490);

        const metadata = {
            order_id: safeOrderId,
            pedido_id: safeOrderId,
            pais_destino: resolvedCountryCode,
            cliente_nombre: String(customer?.name || "").slice(0, 120),
            cliente_telefono: String(customer?.phone || "").slice(0, 30),
            direccion_entrega: `${String(customer?.address || "")}, ${String(customer?.zip || "")} ${String(customer?.city || "")}`.slice(0, 250),
            modalidad_envio: verifiedShipping.label,
            notas_taller: String(customer?.notes || "Sin notas").slice(0, 250),
            resumen_articulos: summaryItems
        };
        if (couponEval.applied && discountCents > 0) {
            metadata.cupon_descuento = couponEval.code;
            metadata.descuento_eur = formatEurFromCents(discountCents);
        }

        Object.entries(metadata).forEach(([k, v]) => {
            params.append(`metadata[${k}]`, v);
            params.append(`payment_intent_data[metadata][${k}]`, v);
        });

        verifiedItems.forEach((item, index) => {
            params.append(`line_items[${index}][price_data][currency]`, "eur");
            params.append(`line_items[${index}][price_data][unit_amount]`, String(item.unitAmountCents));
            params.append(`line_items[${index}][price_data][product_data][name]`, item.name);
            if (item.meta) {
                params.append(`line_items[${index}][price_data][product_data][description]`, item.meta);
            }
            params.append(`line_items[${index}][quantity]`, String(item.qty));
        });

        // Añadir el envío validado por el servidor
        const shippingIndex = verifiedItems.length;
        params.append(`line_items[${shippingIndex}][price_data][currency]`, "eur");
        params.append(`line_items[${shippingIndex}][price_data][unit_amount]`, String(verifiedShipping.cents));
        params.append(
            `line_items[${shippingIndex}][price_data][product_data][name]`,
            verifiedShipping.cents === 0 ? `Envío GRATIS — ${verifiedShipping.label}` : `Gastos de Envío — ${verifiedShipping.label}`
        );
        params.append(
            `line_items[${shippingIndex}][price_data][product_data][description]`,
            `Destino: ${metadata.direccion_entrega}`
        );
        params.append(`line_items[${shippingIndex}][quantity]`, "1");

        if (discountCents > 0) {
            const couponParams = new URLSearchParams();
            couponParams.append("amount_off", String(discountCents));
            couponParams.append("currency", "eur");
            couponParams.append("duration", "once");
            couponParams.append("max_redemptions", "1");
            couponParams.append("name", `Cupon ${couponEval.code}`.slice(0, 40));

            const couponResp = await fetch("https://api.stripe.com/v1/coupons", {
                method: "POST",
                headers: {
                    "Authorization": `Bearer ${stripeSecretKey}`,
                    "Content-Type": "application/x-www-form-urlencoded"
                },
                body: couponParams.toString()
            });
            const stripeCoupon = await couponResp.json().catch(() => ({}));
            if (!couponResp.ok || !stripeCoupon.id) {
                return new Response(
                    JSON.stringify({
                        error: "STRIPE_COUPON_ERROR",
                        message: "No se pudo aplicar el descuento en la pasarela de pago. Inténtalo de nuevo o usa Bizum."
                    }),
                    { status: 502, headers: jsonHeaders }
                );
            }
            params.append("discounts[0][coupon]", stripeCoupon.id);
        }

        const stripeResponse = await fetch("https://api.stripe.com/v1/checkout/sessions", {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${stripeSecretKey}`,
                "Content-Type": "application/x-www-form-urlencoded"
            },
            body: params.toString()
        });

        const sessionData = await stripeResponse.json();

        if (!stripeResponse.ok) {
            return new Response(
                JSON.stringify({
                    error: "STRIPE_API_ERROR",
                    message: "No se pudo iniciar la sesión de pago. Inténtalo de nuevo o usa Bizum."
                }),
                { status: 502, headers: jsonHeaders }
            );
        }

        // Registrar pedido pendiente de Stripe en D1 para que el webhook lo confirme automáticamente
        const orderRecord = {
            order_id: safeOrderId,
            status: "PENDIENTE_STRIPE",
            payment_method: "stripe",
            customer_name: String(customer?.name || "").slice(0, 120),
            customer_email: String(customer?.email || "").slice(0, 120),
            customer_phone: String(customer?.phone || "").slice(0, 40),
            country_code: resolvedCountryCode.slice(0, 16),
            shipping_label: verifiedShipping.label,
            address: `${customer?.address || ""}, ${customer?.zip || ""} ${customer?.city || ""}`.trim().slice(0, 260),
            notes: String(customer?.notes || "").slice(0, 300),
            items_json: JSON.stringify(verifiedItems),
            subtotal_cents: subtotalCents,
            shipping_cents: verifiedShipping.cents,
            discount_code: couponEval.applied ? couponEval.code : "",
            discount_cents: discountCents,
            coupon_redeemed: 0,
            total_cents: totalCents,
            stripe_session_id: String(sessionData.id || ""),
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
        };
        if (ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(persistOrderRecord(env, orderRecord).catch(console.error));
        } else {
            await persistOrderRecord(env, orderRecord).catch(() => {});
        }

        return new Response(
            JSON.stringify({ url: sessionData.url, sessionId: sessionData.id, orderId: safeOrderId }),
            { status: 200, headers: jsonHeaders }
        );
    } catch (_err) {
        return new Response(
            JSON.stringify({ error: "SERVER_ERROR", message: "Error procesando la solicitud de pago." }),
            { status: 500, headers: jsonHeaders }
        );
    }
}

// ============================================================================
// HOLDING ANALYTICS & TELEMETRÍA SIN COOKIES (0 €/mes · 100% RGPD)
// Fórmula Plausible: visitor_hash = SHA256(SALT + IP + UserAgent)[:16]
// ============================================================================

// Memoria efímera para fallback cuando Cloudflare D1 no está configurado aún
if (!globalThis.__HOLDING_TELEMETRY__) {
    globalThis.__HOLDING_TELEMETRY__ = {
        sessions: new Map(),
        events: []
    };
}

function recordInMemoryTelemetry(record) {
    const mem = globalThis.__HOLDING_TELEMETRY__;
    const existing = mem.sessions.get(record.session_id);
    if (existing) {
        existing.duration_sec = Math.max(existing.duration_sec, record.duration_sec);
        existing.updated_at = record.updated_at;
    } else {
        if (mem.sessions.size > 2000) {
            const firstKey = mem.sessions.keys().next().value;
            mem.sessions.delete(firstKey);
        }
        mem.sessions.set(record.session_id, { ...record });
    }
}

function recordInMemoryEvent(ev) {
    const mem = globalThis.__HOLDING_TELEMETRY__;
    if (mem.events.length > 5000) mem.events.shift();
    mem.events.push(ev);
}

let _tablesEnsured = false;
async function ensureTables(db) {
    if (_tablesEnsured || !db) return;
    try {
        await db.prepare(`
            CREATE TABLE IF NOT EXISTS web_telemetry (
                session_id TEXT PRIMARY KEY,
                visitor_hash TEXT NOT NULL,
                path TEXT NOT NULL DEFAULT '/',
                referrer TEXT DEFAULT 'Directo / WhatsApp',
                device_type TEXT DEFAULT 'mobile',
                duration_sec INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        `).run();

        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_telemetry_visitor ON web_telemetry(visitor_hash)`).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_telemetry_created ON web_telemetry(created_at)`).run();

        await db.prepare(`
            CREATE TABLE IF NOT EXISTS analytics_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_name TEXT NOT NULL,
                event_target TEXT DEFAULT '',
                created_at TEXT NOT NULL
            )
        `).run();

        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_events_name ON analytics_events(event_name)`).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_events_created ON analytics_events(created_at)`).run();

        await db.prepare(`
            CREATE TABLE IF NOT EXISTS orders (
                order_id TEXT PRIMARY KEY,
                status TEXT NOT NULL DEFAULT 'PENDIENTE_BIZUM',
                payment_method TEXT NOT NULL,
                customer_name TEXT NOT NULL,
                customer_email TEXT NOT NULL,
                customer_phone TEXT DEFAULT '',
                country_code TEXT DEFAULT 'ES',
                shipping_label TEXT DEFAULT '',
                address TEXT DEFAULT '',
                notes TEXT DEFAULT '',
                items_json TEXT NOT NULL,
                subtotal_cents INTEGER NOT NULL DEFAULT 0,
                shipping_cents INTEGER NOT NULL DEFAULT 0,
                total_cents INTEGER NOT NULL DEFAULT 0,
                stripe_session_id TEXT DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        `).run();

        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_orders_created ON orders(created_at)`).run();

        await db.prepare(`
            CREATE TABLE IF NOT EXISTS discount_codes (
                code TEXT PRIMARY KEY,
                type TEXT NOT NULL DEFAULT 'percent',
                value INTEGER NOT NULL DEFAULT 10,
                min_subtotal_cents INTEGER NOT NULL DEFAULT 0,
                only_country TEXT DEFAULT '',
                max_uses INTEGER NOT NULL DEFAULT 0,
                used_count INTEGER NOT NULL DEFAULT 0,
                expires_at TEXT DEFAULT '',
                active INTEGER NOT NULL DEFAULT 1,
                note TEXT DEFAULT '',
                created_at TEXT NOT NULL
            )
        `).run();

        try { await db.prepare("ALTER TABLE orders ADD COLUMN discount_code TEXT DEFAULT ''").run(); } catch (_e) {}
        try { await db.prepare("ALTER TABLE orders ADD COLUMN discount_cents INTEGER NOT NULL DEFAULT 0").run(); } catch (_e) {}
        try { await db.prepare("ALTER TABLE orders ADD COLUMN coupon_redeemed INTEGER NOT NULL DEFAULT 0").run(); } catch (_e) {}

        // Tablas aisladas para Espacio Sintra (www.espaciosintra.es — Holding Analytics)
        await db.prepare(`
            CREATE TABLE IF NOT EXISTS espaciosintra_telemetry (
                session_id TEXT PRIMARY KEY,
                visitor_hash TEXT NOT NULL,
                path TEXT NOT NULL DEFAULT '/',
                referrer TEXT DEFAULT 'Directo / WhatsApp',
                device_type TEXT DEFAULT 'mobile',
                duration_sec INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        `).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_es_telemetry_visitor ON espaciosintra_telemetry(visitor_hash)`).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_es_telemetry_created ON espaciosintra_telemetry(created_at)`).run();

        await db.prepare(`
            CREATE TABLE IF NOT EXISTS espaciosintra_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_name TEXT NOT NULL,
                event_target TEXT DEFAULT '',
                created_at TEXT NOT NULL
            )
        `).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_es_events_name ON espaciosintra_events(event_name)`).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_es_events_created ON espaciosintra_events(created_at)`).run();

        // Tablas aisladas para Sivise Studio (www.sivisestudio.es — Holding Analytics)
        await db.prepare(`
            CREATE TABLE IF NOT EXISTS sivisestudio_telemetry (
                session_id TEXT PRIMARY KEY,
                visitor_hash TEXT NOT NULL,
                path TEXT NOT NULL DEFAULT '/',
                referrer TEXT DEFAULT 'Directo / WhatsApp',
                device_type TEXT DEFAULT 'mobile',
                duration_sec INTEGER DEFAULT 0,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        `).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_ss_telemetry_visitor ON sivisestudio_telemetry(visitor_hash)`).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_ss_telemetry_created ON sivisestudio_telemetry(created_at)`).run();

        await db.prepare(`
            CREATE TABLE IF NOT EXISTS sivisestudio_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_name TEXT NOT NULL,
                event_target TEXT DEFAULT '',
                created_at TEXT NOT NULL
            )
        `).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_ss_events_name ON sivisestudio_events(event_name)`).run();
        await db.prepare(`CREATE INDEX IF NOT EXISTS idx_ss_events_created ON sivisestudio_events(created_at)`).run();

        _tablesEnsured = true;
    } catch (err) {
        console.error("D1 ensureTables error:", err);
    }
}

async function calculateVisitorHash(request, env) {
    const salt = env.TELEMETRY_SALT || "sivisecraft-holding-telemetry-salt-2026";
    const ip = request.headers.get("cf-connecting-ip") || request.headers.get("x-real-ip") || "127.0.0.1";
    const ua = request.headers.get("user-agent") || "unknown";
    const data = new TextEncoder().encode(salt + ":" + ip + ":" + ua);
    const hashBuf = await crypto.subtle.digest("SHA-256", data);
    const hashArr = Array.from(new Uint8Array(hashBuf));
    const hex = hashArr.map(b => b.toString(16).padStart(2, "0")).join("");
    return hex.slice(0, 16);
}

function detectDeviceType(ua) {
    const s = String(ua || "").toLowerCase();
    if (/android|iphone|ipad|mobile|ipod|blackberry|iemobile|opera mini/i.test(s)) {
        return "mobile";
    }
    return "desktop";
}

function cleanReferrer(ref) {
    if (!ref) return "Directo / WhatsApp";
    const s = String(ref).toLowerCase();
    if (s.includes("tarjeta")) return "Tarjeta QR Paquete";
    if (s.includes("wallapop")) return "Wallapop";
    if (s.includes("vinted")) return "Vinted";
    if (s.includes("etsy")) return "Etsy";
    if (s.includes("instagram")) return "Instagram";
    if (s.includes("tiktok")) return "TikTok";
    if (s.includes("google")) return "Google";
    if (s.includes("facebook") || s.includes("fb")) return "Facebook";
    if (s.includes("whatsapp") || s.includes("wa.me")) return "Directo / WhatsApp";
    try {
        const u = new URL(ref);
        return u.hostname.replace(/^www\./, "");
    } catch {
        return s.slice(0, 50);
    }
}

function resolveTelemetryProject(bodyProject, request) {
    const p = String(bodyProject || "").trim().toLowerCase();
    if (p === "espaciosintra" || p === "espacio-sintra") return "espaciosintra";
    if (p === "sivisestudio" || p === "sivise-studio") return "sivisestudio";
    const origin = (request?.headers?.get("Origin") || "").toLowerCase();
    if (origin.includes("espaciosintra.es")) return "espaciosintra";
    if (origin.includes("sivisestudio.es")) return "sivisestudio";
    return "sivisecraft";
}

async function handleTelemetry(request, env, corsOrigin) {
    const jsonHeaders = { "Content-Type": "application/json", ...getSecurityHeaders(corsOrigin) };
    try {
        const body = await request.json().catch(() => ({}));
        const { session_id, path, referrer, duration_sec, project: bodyProject } = body || {};
        if (!session_id || typeof session_id !== "string" || session_id.length > 64) {
            return new Response(JSON.stringify({ ok: false, error: "INVALID_SESSION" }), { status: 400, headers: jsonHeaders });
        }
        const project = resolveTelemetryProject(bodyProject, request);
        const table = project === "espaciosintra"
            ? "espaciosintra_telemetry"
            : (project === "sivisestudio" ? "sivisestudio_telemetry" : "web_telemetry");
        const ua = request.headers.get("user-agent") || "";
        const visitor_hash = await calculateVisitorHash(request, env);
        const device_type = detectDeviceType(ua);
        const cleanRef = cleanReferrer(referrer);
        const cleanPath = String(path || "/").slice(0, 160);
        const duration = Math.min(3600, Math.max(0, parseInt(duration_sec, 10) || 0));
        const now = new Date().toISOString();

        if (env.DB) {
            await ensureTables(env.DB);
            await env.DB.prepare(`
                INSERT INTO ${table} (session_id, visitor_hash, path, referrer, device_type, duration_sec, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(session_id) DO UPDATE SET
                    duration_sec = MAX(${table}.duration_sec, excluded.duration_sec),
                    updated_at = excluded.updated_at
            `).bind(session_id, visitor_hash, cleanPath, cleanRef, device_type, duration, now, now).run();
        } else if (project === "sivisecraft") {
            recordInMemoryTelemetry({ session_id, visitor_hash, path: cleanPath, referrer: cleanRef, device_type, duration_sec: duration, created_at: now, updated_at: now });
        }

        return new Response(JSON.stringify({ ok: true, project, stored: Boolean(env.DB) }), { status: 200, headers: jsonHeaders });
    } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500, headers: jsonHeaders });
    }
}

async function handleEvents(request, env, corsOrigin) {
    const jsonHeaders = { "Content-Type": "application/json", ...getSecurityHeaders(corsOrigin) };
    try {
        const body = await request.json().catch(() => ({}));
        const { event_name, event_target, project: bodyProject } = body || {};
        if (!event_name || typeof event_name !== "string" || event_name.length > 64) {
            return new Response(JSON.stringify({ ok: false, error: "INVALID_EVENT" }), { status: 400, headers: jsonHeaders });
        }
        const project = resolveTelemetryProject(bodyProject, request);
        const table = project === "espaciosintra"
            ? "espaciosintra_events"
            : (project === "sivisestudio" ? "sivisestudio_events" : "analytics_events");
        const cleanName = event_name.trim().slice(0, 64);
        const cleanTarget = String(event_target || "").trim().slice(0, 128);
        const now = new Date().toISOString();

        if (env.DB) {
            await ensureTables(env.DB);
            await env.DB.prepare(`
                INSERT INTO ${table} (event_name, event_target, created_at)
                VALUES (?, ?, ?)
            `).bind(cleanName, cleanTarget, now).run();
        } else if (project === "sivisecraft") {
            recordInMemoryEvent({ event_name: cleanName, event_target: cleanTarget, created_at: now });
        }

        return new Response(JSON.stringify({ ok: true, project, stored: Boolean(env.DB) }), { status: 200, headers: jsonHeaders });
    } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500, headers: jsonHeaders });
    }
}

function buildDailySeries(trafficRows, convRows, numDays = 30) {
    const tMap = {};
    (trafficRows || []).forEach(r => {
        if (r && r.day) tMap[r.day] = { pv: Number(r.pv || 0), uv: Number(r.uv || 0) };
    });
    const cMap = {};
    (convRows || []).forEach(r => {
        if (r && r.day) cMap[r.day] = Number(r.c || 0);
    });
    const out = [];
    const now = new Date();
    for (let i = numDays - 1; i >= 0; i--) {
        const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - i));
        const key = d.toISOString().slice(0, 10);
        out.push({
            day: key,
            pv: tMap[key]?.pv || 0,
            uv: tMap[key]?.uv || 0,
            conversions: cMap[key] || 0
        });
    }
    return out;
}

async function handleEspacioSintraAdminStats(env, jsonHeaders) {
    if (!env.DB) {
        return new Response(JSON.stringify({
            ok: true,
            project: "espaciosintra",
            storage: "no_d1",
            traffic: {
                total_pageviews: 0, unique_visitors: 0, today_pageviews: 0, today_unique_visitors: 0,
                returning_visitors: 0, retention_rate_pct: 0, avg_duration_sec: 0,
                by_device: { mobile: 0, desktop: 0 }, by_source: {}, top_pages: [],
                whatsapp_clicks_today: 0, whatsapp_by_source: [],
                funnel: { landing_views: 0, tarifas_views: 0, galeria_views: 0, reservar_views: 0, tarifa_selects: 0, whatsapp_clicks: 0, phone_clicks: 0 }
            }
        }), { status: 200, headers: jsonHeaders });
    }
    await ensureTables(env.DB);
    const [
        totalPvRow,
        uniqVisRow,
        todayPvRow,
        todayUniqRow,
        returningRow,
        avgDurRow,
        byDeviceRows,
        bySourceRows,
        topPagesRows,
        landingViewsRow,
        tarifasViewsRow,
        galeriaViewsRow,
        reservarViewsRow,
        tarifaSelectsRow,
        waClicksRow,
        waTodayRow,
        phoneClicksRow,
        waBySourceRows,
        dailyTrafficRows,
        dailyConvRows
    ] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_telemetry").first(),
        env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) as c FROM espaciosintra_telemetry").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_telemetry WHERE created_at >= date('now')").first(),
        env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) as c FROM espaciosintra_telemetry WHERE created_at >= date('now')").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM (SELECT visitor_hash FROM espaciosintra_telemetry GROUP BY visitor_hash HAVING COUNT(*) > 1)").first(),
        env.DB.prepare("SELECT ROUND(AVG(duration_sec)) as c FROM espaciosintra_telemetry WHERE duration_sec > 0").first(),
        env.DB.prepare("SELECT device_type, COUNT(*) as count FROM espaciosintra_telemetry GROUP BY device_type").all(),
        env.DB.prepare("SELECT referrer, COUNT(*) as count FROM espaciosintra_telemetry GROUP BY referrer ORDER BY count DESC LIMIT 8").all(),
        env.DB.prepare("SELECT path, COUNT(*) as count FROM espaciosintra_telemetry GROUP BY path ORDER BY count DESC LIMIT 10").all(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_telemetry WHERE path = '/' OR path = '/index.html'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_telemetry WHERE path LIKE '/tarifas%'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_telemetry WHERE path LIKE '/galeria%'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_telemetry WHERE path LIKE '/reservar%'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_events WHERE event_name = 'select_tarifa'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_events WHERE event_name = 'click_whatsapp'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_events WHERE event_name = 'click_whatsapp' AND created_at >= date('now')").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM espaciosintra_events WHERE event_name = 'click_phone'").first(),
        env.DB.prepare("SELECT event_target as source, COUNT(*) as count FROM espaciosintra_events WHERE event_name = 'click_whatsapp' AND event_target != '' GROUP BY event_target ORDER BY count DESC LIMIT 10").all(),
        env.DB.prepare("SELECT substr(created_at, 1, 10) as day, COUNT(*) as pv, COUNT(DISTINCT visitor_hash) as uv FROM espaciosintra_telemetry WHERE created_at >= date('now', '-30 days') GROUP BY day ORDER BY day ASC").all(),
        env.DB.prepare("SELECT substr(created_at, 1, 10) as day, COUNT(*) as c FROM espaciosintra_events WHERE event_name IN ('click_whatsapp', 'click_phone') AND created_at >= date('now', '-30 days') GROUP BY day ORDER BY day ASC").all()
    ]);

    const totalVisitors = uniqVisRow?.c || 0;
    const returningVisitors = returningRow?.c || 0;
    const retentionPct = totalVisitors > 0 ? Math.round((returningVisitors / totalVisitors) * 1000) / 10 : 0;
    const waClicks = waClicksRow?.c || 0;
    const totalPv = totalPvRow?.c || 0;
    const conversionPct = totalVisitors > 0 ? Math.round((waClicks / totalVisitors) * 1000) / 10 : 0;

    const byDevice = { mobile: 0, desktop: 0 };
    (byDeviceRows?.results || []).forEach(r => { byDevice[r.device_type] = r.count; });

    const bySource = {};
    (bySourceRows?.results || []).forEach(r => { bySource[r.referrer] = r.count; });

    return new Response(JSON.stringify({
        ok: true,
        project: "espaciosintra",
        storage: "d1",
        traffic: {
            total_pageviews: totalPv,
            unique_visitors: totalVisitors,
            today_pageviews: todayPvRow?.c || 0,
            today_unique_visitors: todayUniqRow?.c || 0,
            returning_visitors: returningVisitors,
            retention_rate_pct: retentionPct,
            avg_duration_sec: avgDurRow?.c || 0,
            whatsapp_conversion_pct: conversionPct,
            whatsapp_clicks_today: waTodayRow?.c || 0,
            by_device: byDevice,
            by_source: bySource,
            top_pages: topPagesRows?.results || [],
            whatsapp_by_source: waBySourceRows?.results || [],
            daily: buildDailySeries(dailyTrafficRows?.results, dailyConvRows?.results, 30),
            funnel: {
                landing_views: landingViewsRow?.c || 0,
                tarifas_views: tarifasViewsRow?.c || 0,
                galeria_views: galeriaViewsRow?.c || 0,
                reservar_views: reservarViewsRow?.c || 0,
                tarifa_selects: tarifaSelectsRow?.c || 0,
                whatsapp_clicks: waClicks,
                phone_clicks: phoneClicksRow?.c || 0
            }
        }
    }), { status: 200, headers: jsonHeaders });
}

async function handleSiviseStudioAdminStats(env, jsonHeaders) {
    if (!env.DB) {
        return new Response(JSON.stringify({
            ok: true,
            project: "sivisestudio",
            storage: "no_d1",
            traffic: {
                total_pageviews: 0, unique_visitors: 0, today_pageviews: 0, today_unique_visitors: 0,
                returning_visitors: 0, retention_rate_pct: 0, avg_duration_sec: 0,
                by_device: { mobile: 0, desktop: 0 }, by_source: {}, top_pages: [],
                funnel: { landing_views: 0, blog_views: 0, project_opens: 0, contact_submits: 0 }
            }
        }), { status: 200, headers: jsonHeaders });
    }
    await ensureTables(env.DB);
    const [
        totalPvRow, uniqVisRow, todayPvRow, todayUniqRow, returningRow, avgDurRow,
        byDeviceRows, bySourceRows, topPagesRows,
        landingViewsRow, blogViewsRow, projectOpensRow, contactSubmitsRow,
        dailyTrafficRows, dailyConvRows
    ] = await Promise.all([
        env.DB.prepare("SELECT COUNT(*) as c FROM sivisestudio_telemetry").first(),
        env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) as c FROM sivisestudio_telemetry").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM sivisestudio_telemetry WHERE created_at >= date('now')").first(),
        env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) as c FROM sivisestudio_telemetry WHERE created_at >= date('now')").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM (SELECT visitor_hash FROM sivisestudio_telemetry GROUP BY visitor_hash HAVING COUNT(*) > 1)").first(),
        env.DB.prepare("SELECT ROUND(AVG(duration_sec)) as c FROM sivisestudio_telemetry WHERE duration_sec > 0").first(),
        env.DB.prepare("SELECT device_type, COUNT(*) as count FROM sivisestudio_telemetry GROUP BY device_type").all(),
        env.DB.prepare("SELECT referrer, COUNT(*) as count FROM sivisestudio_telemetry GROUP BY referrer ORDER BY count DESC LIMIT 8").all(),
        env.DB.prepare("SELECT path, COUNT(*) as count FROM sivisestudio_telemetry GROUP BY path ORDER BY count DESC LIMIT 10").all(),
        env.DB.prepare("SELECT COUNT(*) as c FROM sivisestudio_telemetry WHERE path = '/' OR path = '/index.html'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM sivisestudio_telemetry WHERE path LIKE '%blog%'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM sivisestudio_events WHERE event_name = 'open_project'").first(),
        env.DB.prepare("SELECT COUNT(*) as c FROM sivisestudio_events WHERE event_name = 'contact_submit'").first(),
        env.DB.prepare("SELECT substr(created_at, 1, 10) as day, COUNT(*) as pv, COUNT(DISTINCT visitor_hash) as uv FROM sivisestudio_telemetry WHERE created_at >= date('now', '-30 days') GROUP BY day ORDER BY day ASC").all(),
        env.DB.prepare("SELECT substr(created_at, 1, 10) as day, COUNT(*) as c FROM sivisestudio_events WHERE event_name = 'contact_submit' AND created_at >= date('now', '-30 days') GROUP BY day ORDER BY day ASC").all()
    ]);

    const totalVisitors = uniqVisRow?.c || 0;
    const returningVisitors = returningRow?.c || 0;
    const retentionPct = totalVisitors > 0 ? Math.round((returningVisitors / totalVisitors) * 1000) / 10 : 0;
    const byDevice = { mobile: 0, desktop: 0 };
    (byDeviceRows?.results || []).forEach(r => { byDevice[r.device_type] = r.count; });
    const bySource = {};
    (bySourceRows?.results || []).forEach(r => { bySource[r.referrer] = r.count; });

    return new Response(JSON.stringify({
        ok: true,
        project: "sivisestudio",
        storage: "d1",
        traffic: {
            total_pageviews: totalPvRow?.c || 0,
            unique_visitors: totalVisitors,
            today_pageviews: todayPvRow?.c || 0,
            today_unique_visitors: todayUniqRow?.c || 0,
            returning_visitors: returningVisitors,
            retention_rate_pct: retentionPct,
            avg_duration_sec: avgDurRow?.c || 0,
            by_device: byDevice,
            by_source: bySource,
            top_pages: topPagesRows?.results || [],
            daily: buildDailySeries(dailyTrafficRows?.results, dailyConvRows?.results, 30),
            funnel: {
                landing_views: landingViewsRow?.c || 0,
                blog_views: blogViewsRow?.c || 0,
                project_opens: projectOpensRow?.c || 0,
                contact_submits: contactSubmitsRow?.c || 0
            }
        }
    }), { status: 200, headers: jsonHeaders });
}

async function handleAdminStats(request, env, url, corsOrigin) {
    const jsonHeaders = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        ...getSecurityHeaders(corsOrigin)
    };

    const adminKey = (env.ADMIN_KEY || "").trim();
    const providedKey = request.headers.get("X-Admin-Key") || url.searchParams.get("key");
    if (!adminKey || !providedKey || providedKey !== adminKey) {
        return new Response(JSON.stringify({ ok: false, error: "UNAUTHORIZED" }), { status: 401, headers: jsonHeaders });
    }

    const reqProject = (url.searchParams.get("project") || "").trim().toLowerCase();
    if (reqProject === "espaciosintra" || reqProject === "espacio-sintra") {
        return handleEspacioSintraAdminStats(env, jsonHeaders);
    }
    if (reqProject === "sivisestudio" || reqProject === "sivise-studio") {
        return handleSiviseStudioAdminStats(env, jsonHeaders);
    }

    if (env.DB) {
        await ensureTables(env.DB);
        try {
            const [
                totalPvRow,
                uniqVisRow,
                todayPvRow,
                todayUniqRow,
                returningRow,
                avgDurRow,
                byDeviceRows,
                bySourceRows,
                landingViewsRow,
                catalogViewsRow,
                detailViewsRow,
                cartAddRow,
                checkoutOpenRow,
                ordersRow,
                topProductsRows,
                topPagesRows,
                dailyTrafficRows,
                dailyOrdersRows
            ] = await Promise.all([
                env.DB.prepare("SELECT COUNT(*) as c FROM web_telemetry").first(),
                env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) as c FROM web_telemetry").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM web_telemetry WHERE created_at >= date('now')").first(),
                env.DB.prepare("SELECT COUNT(DISTINCT visitor_hash) as c FROM web_telemetry WHERE created_at >= date('now')").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM (SELECT visitor_hash FROM web_telemetry GROUP BY visitor_hash HAVING COUNT(*) > 1)").first(),
                env.DB.prepare("SELECT ROUND(AVG(duration_sec)) as c FROM web_telemetry WHERE duration_sec > 0").first(),
                env.DB.prepare("SELECT device_type, COUNT(*) as count FROM web_telemetry GROUP BY device_type").all(),
                env.DB.prepare("SELECT referrer, COUNT(*) as count FROM web_telemetry GROUP BY referrer ORDER BY count DESC LIMIT 8").all(),
                env.DB.prepare("SELECT COUNT(*) as c FROM web_telemetry WHERE path = '/' OR path = '/index.html'").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM web_telemetry WHERE path LIKE '%catalogo%'").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM analytics_events WHERE event_name = 'view_product'").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM analytics_events WHERE event_name = 'add_to_cart'").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM analytics_events WHERE event_name = 'open_checkout'").first(),
                env.DB.prepare("SELECT COUNT(*) as c FROM orders WHERE status != 'CANCELADO'").first(),
                env.DB.prepare("SELECT event_target as name, COUNT(*) as count FROM analytics_events WHERE event_name IN ('view_product', 'add_to_cart') AND event_target != '' GROUP BY event_target ORDER BY count DESC LIMIT 6").all(),
                env.DB.prepare("SELECT path, COUNT(*) as pageviews, COUNT(DISTINCT visitor_hash) as unique_visitors, SUM(CASE WHEN created_at >= date('now') THEN 1 ELSE 0 END) as today_pageviews, ROUND(AVG(CASE WHEN duration_sec > 0 THEN duration_sec END)) as avg_duration_sec FROM web_telemetry GROUP BY path ORDER BY pageviews DESC LIMIT 40").all(),
                env.DB.prepare("SELECT substr(created_at, 1, 10) as day, COUNT(*) as pv, COUNT(DISTINCT visitor_hash) as uv FROM web_telemetry WHERE created_at >= date('now', '-30 days') GROUP BY day ORDER BY day ASC").all(),
                env.DB.prepare("SELECT substr(created_at, 1, 10) as day, COUNT(*) as c FROM orders WHERE status != 'CANCELADO' AND created_at >= date('now', '-30 days') GROUP BY day ORDER BY day ASC").all()
            ]);

            let recentOrders = [];
            try {
                const ordersRes = await env.DB.prepare("SELECT * FROM orders ORDER BY created_at DESC LIMIT 25").all();
                recentOrders = (ordersRes?.results || []).map(o => ({
                    ...o,
                    total: Number(((o.total_cents || 0) / 100).toFixed(2)),
                    subtotal: Number(((o.subtotal_cents || 0) / 100).toFixed(2)),
                    shipping: Number(((o.shipping_cents || 0) / 100).toFixed(2)),
                    discount: Number(((o.discount_cents || 0) / 100).toFixed(2)),
                    items: (() => { try { return JSON.parse(o.items_json || "[]"); } catch { return []; } })()
                }));
            } catch (_e) {}

            let discountCodes = [];
            try {
                const couponsRes = await env.DB.prepare("SELECT * FROM discount_codes ORDER BY created_at DESC LIMIT 100").all();
                discountCodes = couponsRes?.results || [];
            } catch (_e) {}

            const totalVisitors = uniqVisRow?.c || 0;
            const returningVisitors = returningRow?.c || 0;
            const retentionPct = totalVisitors > 0 ? Math.round((returningVisitors / totalVisitors) * 1000) / 10 : 0;

            const byDevice = {};
            (byDeviceRows?.results || []).forEach(r => { byDevice[r.device_type] = r.count; });

            const bySource = {};
            (bySourceRows?.results || []).forEach(r => { bySource[r.referrer] = r.count; });

            return new Response(JSON.stringify({
                ok: true,
                project: "sivisecraft",
                storage: "d1",
                notifications_config: {
                    resend: Boolean(env.RESEND_API_KEY),
                    owner_email: Boolean(env.OWNER_EMAIL),
                    ntfy: Boolean(env.NTFY_TOPIC),
                    telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
                    stripe_webhook: Boolean(env.STRIPE_WEBHOOK_SECRET)
                },
                recent_orders: recentOrders,
                discount_codes: discountCodes,
                traffic: {
                    total_pageviews: totalPvRow?.c || 0,
                    unique_visitors: totalVisitors,
                    today_pageviews: todayPvRow?.c || 0,
                    today_unique_visitors: todayUniqRow?.c || 0,
                    returning_visitors: returningVisitors,
                    retention_rate_pct: retentionPct,
                    avg_duration_sec: avgDurRow?.c || 0,
                    by_device: byDevice,
                    by_source: bySource,
                    daily: buildDailySeries(dailyTrafficRows?.results, dailyOrdersRows?.results, 30),
                    funnel: {
                        landing_views: landingViewsRow?.c || 0,
                        catalog_views: catalogViewsRow?.c || 0,
                        detail_views: detailViewsRow?.c || 0,
                        cart_adds: cartAddRow?.c || 0,
                        checkout_opens: checkoutOpenRow?.c || 0,
                        orders_submitted: ordersRow?.c || 0
                    },
                    top_products: topProductsRows?.results || [],
                    top_pages: (topPagesRows?.results || []).map(p => ({
                        path: p.path || "/",
                        count: p.pageviews || 0,
                        pageviews: p.pageviews || 0,
                        unique_visitors: p.unique_visitors || 0,
                        today_pageviews: p.today_pageviews || 0,
                        avg_duration_sec: p.avg_duration_sec || 0
                    }))
                }
            }), { status: 200, headers: jsonHeaders });
        } catch (err) {
            console.error("D1 query error, falling back to memory:", err);
        }
    }

    // In-memory fallback
    const mem = globalThis.__HOLDING_TELEMETRY__;
    const sessions = Array.from(mem.sessions.values());
    const events = mem.events;
    const nowIsoDate = new Date().toISOString().slice(0, 10);

    const totalPageviews = sessions.length;
    const uniqueHashes = new Set(sessions.map(s => s.visitor_hash));
    const uniqueVisitors = uniqueHashes.size;

    const todaySessions = sessions.filter(s => s.created_at.startsWith(nowIsoDate));
    const todayPageviews = todaySessions.length;
    const todayUniqueVisitors = new Set(todaySessions.map(s => s.visitor_hash)).size;

    const hashCounts = {};
    sessions.forEach(s => { hashCounts[s.visitor_hash] = (hashCounts[s.visitor_hash] || 0) + 1; });
    const returningVisitors = Object.values(hashCounts).filter(c => c > 1).length;
    const retentionPct = uniqueVisitors > 0 ? Math.round((returningVisitors / uniqueVisitors) * 1000) / 10 : 0;

    const validDurations = sessions.map(s => s.duration_sec).filter(d => d > 0);
    const avgDuration = validDurations.length > 0 ? Math.round(validDurations.reduce((a, b) => a + b, 0) / validDurations.length) : 0;

    const byDevice = { mobile: 0, desktop: 0 };
    sessions.forEach(s => { byDevice[s.device_type] = (byDevice[s.device_type] || 0) + 1; });

    const bySource = {};
    sessions.forEach(s => { bySource[s.referrer] = (bySource[s.referrer] || 0) + 1; });

    const funnel = {
        landing_views: sessions.filter(s => s.path === "/" || s.path === "/index.html").length,
        catalog_views: sessions.filter(s => s.path.includes("catalogo")).length,
        detail_views: events.filter(e => e.event_name === "view_product").length,
        cart_adds: events.filter(e => e.event_name === "add_to_cart").length,
        checkout_opens: events.filter(e => e.event_name === "open_checkout").length,
        orders_submitted: events.filter(e => e.event_name === "order_submitted").length
    };

    const prodCounts = {};
    events.filter(e => (e.event_name === "view_product" || e.event_name === "add_to_cart") && e.event_target).forEach(e => {
        prodCounts[e.event_target] = (prodCounts[e.event_target] || 0) + 1;
    });
    const topProducts = Object.entries(prodCounts).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count).slice(0, 6);

    const pageMap = {};
    sessions.forEach(s => {
        const p = s.path || "/";
        if (!pageMap[p]) pageMap[p] = { path: p, pageviews: 0, visitors: new Set(), today_pageviews: 0, durSum: 0, durCount: 0 };
        pageMap[p].pageviews += 1;
        pageMap[p].visitors.add(s.visitor_hash);
        if (s.created_at.startsWith(nowIsoDate)) pageMap[p].today_pageviews += 1;
        if (s.duration_sec > 0) { pageMap[p].durSum += s.duration_sec; pageMap[p].durCount += 1; }
    });
    const topPages = Object.values(pageMap)
        .map(x => ({
            path: x.path,
            count: x.pageviews,
            pageviews: x.pageviews,
            unique_visitors: x.visitors.size,
            today_pageviews: x.today_pageviews,
            avg_duration_sec: x.durCount > 0 ? Math.round(x.durSum / x.durCount) : 0
        }))
        .sort((a, b) => b.pageviews - a.pageviews)
        .slice(0, 40);

    return new Response(JSON.stringify({
        ok: true,
        project: "sivisecraft",
        storage: "in_memory (pendiente enlazar D1)",
        notifications_config: {
            resend: Boolean(env.RESEND_API_KEY),
            owner_email: Boolean(env.OWNER_EMAIL),
            ntfy: Boolean(env.NTFY_TOPIC),
            telegram: Boolean(env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID),
            stripe_webhook: Boolean(env.STRIPE_WEBHOOK_SECRET)
        },
        recent_orders: [],
        discount_codes: [],
        traffic: {
            total_pageviews: totalPageviews,
            unique_visitors: uniqueVisitors,
            today_pageviews: todayPageviews,
            today_unique_visitors: todayUniqueVisitors,
            returning_visitors: returningVisitors,
            retention_rate_pct: retentionPct,
            avg_duration_sec: avgDuration,
            by_device: byDevice,
            by_source: bySource,
            funnel,
            top_products: topProducts,
            top_pages: topPages
        }
    }), { status: 200, headers: jsonHeaders });
}

// ============================================================================
// PERSISTENCIA DE PEDIDOS (D1) + WEBHOOK STRIPE + HOLDING NOTIFICATIONS ENGINE
// Skill: holding-notifications (Resend + ntfy.sh + Telegram · 0 €/mes)
// ============================================================================

function formatEurFromCents(cents) {
    return (Number(cents || 0) / 100).toFixed(2).replace(".", ",") + " €";
}

function normalizeCouponCode(rawCode) {
    return String(rawCode || "")
        .trim()
        .toUpperCase()
        .replace(/[^A-Z0-9_-]/g, "")
        .slice(0, 32);
}

function generateRandomCouponCode() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    const arr = new Uint8Array(6);
    crypto.getRandomValues(arr);
    return "SC-" + Array.from(arr, b => alphabet[b % alphabet.length]).join("");
}

async function evaluateDiscountCode(env, rawCode, subtotalCents, shippingCents, countryCode) {
    const code = normalizeCouponCode(rawCode);
    if (!code) {
        return { applied: false, valid: true, code: "", discountCents: 0, label: "" };
    }
    if (!env.DB) {
        return {
            applied: false,
            valid: false,
            error: "COUPON_DB_UNAVAILABLE",
            message: "Servicio de cupones no disponible temporalmente."
        };
    }

    await ensureTables(env.DB);
    const row = await env.DB.prepare("SELECT * FROM discount_codes WHERE code = ? LIMIT 1").bind(code).first();

    if (!row || !Number(row.active)) {
        return {
            applied: false,
            valid: false,
            error: "COUPON_INVALID",
            message: "El código de descuento no es válido o no está activo."
        };
    }

    const todayStr = new Date().toISOString().slice(0, 10);
    if (row.expires_at && todayStr > String(row.expires_at).slice(0, 10)) {
        return {
            applied: false,
            valid: false,
            error: "COUPON_EXPIRED",
            message: "Este código de descuento ha caducado."
        };
    }

    if (Number(row.max_uses) > 0 && Number(row.used_count) >= Number(row.max_uses)) {
        return {
            applied: false,
            valid: false,
            error: "COUPON_MAX_USES",
            message: "Este código ya ha agotado su número máximo de usos."
        };
    }

    const minCents = Number(row.min_subtotal_cents || 0);
    if (minCents > 0 && subtotalCents < minCents) {
        return {
            applied: false,
            valid: false,
            error: "COUPON_MIN_SUBTOTAL",
            message: `Este código requiere al menos ${formatEurFromCents(minCents)} en productos.`
        };
    }

    const cc = String(countryCode || "ES").toUpperCase();
    const onlyCountry = String(row.only_country || "").toUpperCase();
    if (onlyCountry === "ES" && cc !== "ES") {
        return {
            applied: false,
            valid: false,
            error: "COUPON_COUNTRY",
            message: "Este código solo es válido para envíos a España."
        };
    }
    if (onlyCountry === "UE" && cc !== "ES" && COUNTRY_TO_TIER[cc] !== "ue") {
        return {
            applied: false,
            valid: false,
            error: "COUPON_COUNTRY",
            message: "Este código solo es válido para envíos en España y Unión Europea."
        };
    }

    if (row.type === "free_shipping" && shippingCents <= 0) {
        return {
            applied: false,
            valid: false,
            error: "COUPON_ALREADY_FREE_SHIPPING",
            message: "¡Tu pedido ya tiene Envío GRATIS sin necesidad de cupón!"
        };
    }

    let discountCents = 0;
    let label = "";
    if (row.type === "percent") {
        const pct = Math.max(0, Math.min(100, Number(row.value || 0)));
        discountCents = Math.min(subtotalCents, Math.round((subtotalCents * pct) / 100));
        label = `-${pct}%`;
    } else if (row.type === "fixed") {
        const fix = Math.max(0, Number(row.value || 0));
        discountCents = Math.min(subtotalCents, fix);
        label = `-${formatEurFromCents(fix)}`;
    } else if (row.type === "free_shipping") {
        discountCents = Math.max(0, shippingCents);
        label = "Envío gratis";
    }

    return {
        applied: true,
        valid: true,
        code: row.code,
        type: row.type,
        value: Number(row.value || 0),
        min_subtotal_cents: minCents,
        only_country: onlyCountry,
        discountCents,
        label
    };
}

async function handleValidateCoupon(request, env, corsOrigin) {
    const jsonHeaders = { "Content-Type": "application/json", ...getSecurityHeaders(corsOrigin) };
    try {
        const body = await request.json();
        const { code, items, countryCode, shippingTierId, shippingTierLabel } = body || {};

        if (!items || !Array.isArray(items) || items.length === 0) {
            return new Response(
                JSON.stringify({ ok: false, error: "INVALID_CART", message: "Añade algún producto al carrito primero." }),
                { status: 400, headers: jsonHeaders }
            );
        }

        let subtotalCents = 0;
        for (const item of items) {
            const qty = Number(item.qty || 1);
            if (!Number.isInteger(qty) || qty < 1 || qty > 25) continue;
            const product = lookupCatalogProduct(item);
            const unitCents = product
                ? (product.resolveVariantCents ? product.resolveVariantCents(item.meta) : product.baseCents)
                : Math.max(0, Math.round(Number(item.price || 0) * 100));
            subtotalCents += unitCents * qty;
        }

        const resolvedCountry = String(countryCode || "ES").toUpperCase();
        // El envío gratis se evalúa sobre el subtotal original SIN descuento
        const verifiedShipping = resolveShippingCents(shippingTierLabel, subtotalCents, shippingTierId, resolvedCountry);
        const evalRes = await evaluateDiscountCode(env, code, subtotalCents, verifiedShipping.cents, resolvedCountry);

        if (!evalRes.valid || !evalRes.applied) {
            return new Response(
                JSON.stringify({
                    ok: false,
                    error: evalRes.error || "COUPON_INVALID",
                    message: evalRes.message || "El código de descuento no es válido."
                }),
                { status: 200, headers: jsonHeaders }
            );
        }

        const totalCents = Math.max(0, subtotalCents + verifiedShipping.cents - evalRes.discountCents);
        return new Response(
            JSON.stringify({
                ok: true,
                coupon: evalRes,
                subtotalCents,
                shippingCents: verifiedShipping.cents,
                discountCents: evalRes.discountCents,
                totalCents
            }),
            { status: 200, headers: jsonHeaders }
        );
    } catch (_err) {
        return new Response(
            JSON.stringify({ ok: false, error: "SERVER_ERROR", message: "No se pudo validar el código ahora mismo." }),
            { status: 500, headers: jsonHeaders }
        );
    }
}

async function handleAdminCoupons(request, env, url, corsOrigin) {
    const jsonHeaders = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        ...getSecurityHeaders(corsOrigin)
    };
    const adminKey = (env.ADMIN_KEY || "").trim();
    const providedKey = request.headers.get("X-Admin-Key") || url.searchParams.get("key");
    if (!adminKey || !providedKey || providedKey !== adminKey) {
        return new Response(JSON.stringify({ ok: false, error: "UNAUTHORIZED" }), { status: 401, headers: jsonHeaders });
    }
    if (!env.DB) {
        return new Response(JSON.stringify({ ok: false, error: "DB_UNAVAILABLE" }), { status: 503, headers: jsonHeaders });
    }

    try {
        await ensureTables(env.DB);
        const body = await request.json();
        const action = String(body?.action || "").toLowerCase();

        if (action === "create") {
            let code = normalizeCouponCode(body.code);
            if (!code) code = generateRandomCouponCode();
            if (code.length < 3 || code.length > 24) {
                return new Response(JSON.stringify({ ok: false, error: "El código debe tener entre 3 y 24 caracteres." }), { status: 400, headers: jsonHeaders });
            }

            const type = ["percent", "fixed", "free_shipping"].includes(body.type) ? body.type : "percent";
            let value = 0;
            if (type === "percent") {
                value = Math.round(Number(body.value || 0));
                if (!Number.isFinite(value) || value < 1 || value > 100) {
                    return new Response(JSON.stringify({ ok: false, error: "El porcentaje debe estar entre 1 y 100." }), { status: 400, headers: jsonHeaders });
                }
            } else if (type === "fixed") {
                value = body.value_cents != null
                    ? Math.round(Number(body.value_cents))
                    : Math.round(Number(body.value_eur ?? body.value ?? 0) * 100);
                if (!Number.isFinite(value) || value <= 0) {
                    return new Response(JSON.stringify({ ok: false, error: "El descuento fijo en € debe ser mayor que 0." }), { status: 400, headers: jsonHeaders });
                }
            }

            const minSubtotalCents = body.min_subtotal_cents != null
                ? Math.max(0, Math.round(Number(body.min_subtotal_cents)))
                : Math.max(0, Math.round(Number(body.min_subtotal_eur || 0) * 100));
            const onlyCountry = ["", "ES", "UE"].includes(String(body.only_country || "").toUpperCase())
                ? String(body.only_country || "").toUpperCase()
                : "";
            const maxUses = Math.max(0, Math.round(Number(body.max_uses || 0)));
            const expiresAt = /^\d{4}-\d{2}-\d{2}$/.test(String(body.expires_at || "").trim())
                ? String(body.expires_at).trim()
                : "";
            const note = String(body.note || "").trim().slice(0, 140);
            const now = new Date().toISOString();

            await env.DB.prepare(`
                INSERT INTO discount_codes (
                    code, type, value, min_subtotal_cents, only_country, max_uses, used_count, expires_at, active, note, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 1, ?, ?)
                ON CONFLICT(code) DO UPDATE SET
                    type = excluded.type,
                    value = excluded.value,
                    min_subtotal_cents = excluded.min_subtotal_cents,
                    only_country = excluded.only_country,
                    max_uses = excluded.max_uses,
                    expires_at = excluded.expires_at,
                    active = 1,
                    note = excluded.note
            `).bind(code, type, value, minSubtotalCents, onlyCountry, maxUses, expiresAt, note, now).run();

            return new Response(JSON.stringify({ ok: true, code }), { status: 200, headers: jsonHeaders });
        }

        if (action === "toggle") {
            const code = normalizeCouponCode(body.code);
            const active = body.active ? 1 : 0;
            if (!code) {
                return new Response(JSON.stringify({ ok: false, error: "MISSING_CODE" }), { status: 400, headers: jsonHeaders });
            }
            await env.DB.prepare("UPDATE discount_codes SET active = ? WHERE code = ?").bind(active, code).run();
            return new Response(JSON.stringify({ ok: true, code, active }), { status: 200, headers: jsonHeaders });
        }

        if (action === "delete") {
            const code = normalizeCouponCode(body.code);
            if (!code) {
                return new Response(JSON.stringify({ ok: false, error: "MISSING_CODE" }), { status: 400, headers: jsonHeaders });
            }
            await env.DB.prepare("DELETE FROM discount_codes WHERE code = ?").bind(code).run();
            return new Response(JSON.stringify({ ok: true, code }), { status: 200, headers: jsonHeaders });
        }

        return new Response(JSON.stringify({ ok: false, error: "UNKNOWN_ACTION" }), { status: 400, headers: jsonHeaders });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), { status: 500, headers: jsonHeaders });
    }
}

function generateRandom6DigitOrderId(prefix = "SC") {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    const num = 100000 + (arr[0] % 900000);
    return `${prefix}-${num}`;
}

async function ensureUniqueOrderId(env, requestedId) {
    const cleaned = String(requestedId || "").replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32);
    let candidate = /^SC-\d{6,}$/.test(cleaned) ? cleaned : generateRandom6DigitOrderId("SC");

    if (!env.DB) return candidate;

    await ensureTables(env.DB);
    for (let attempt = 0; attempt < 10; attempt++) {
        const existing = await env.DB.prepare("SELECT 1 FROM orders WHERE order_id = ? LIMIT 1")
            .bind(candidate)
            .first();
        if (!existing) return candidate;
        candidate = generateRandom6DigitOrderId("SC");
    }
    return `SC-${Date.now().toString().slice(-6)}${Math.floor(10 + Math.random() * 90)}`;
}

async function persistOrderRecord(env, order) {
    if (!env.DB) return false;
    await ensureTables(env.DB);
    await env.DB.prepare(`
        INSERT INTO orders (
            order_id, status, payment_method, customer_name, customer_email, customer_phone,
            country_code, shipping_label, address, notes, items_json,
            subtotal_cents, shipping_cents, discount_code, discount_cents, coupon_redeemed,
            total_cents, stripe_session_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(order_id) DO UPDATE SET
            status = excluded.status,
            coupon_redeemed = CASE WHEN excluded.coupon_redeemed > orders.coupon_redeemed THEN excluded.coupon_redeemed ELSE orders.coupon_redeemed END,
            stripe_session_id = CASE WHEN excluded.stripe_session_id != '' THEN excluded.stripe_session_id ELSE orders.stripe_session_id END,
            updated_at = excluded.updated_at
    `).bind(
        order.order_id,
        order.status,
        order.payment_method,
        order.customer_name,
        order.customer_email,
        order.customer_phone,
        order.country_code,
        order.shipping_label,
        order.address,
        order.notes,
        order.items_json,
        order.subtotal_cents,
        order.shipping_cents,
        order.discount_code || "",
        Number(order.discount_cents || 0),
        Number(order.coupon_redeemed || 0),
        order.total_cents,
        order.stripe_session_id || "",
        order.created_at,
        order.updated_at
    ).run();
    return true;
}

async function sendResendEmail(env, { to, subject, html, replyTo }) {
    if (!env.RESEND_API_KEY || !to) return { ok: false, skipped: "no_resend_key" };
    const from = env.NOTIFY_FROM_EMAIL || "SiviseCraft <pedidos@sivisecraft.es>";
    const payload = {
        from,
        to: Array.isArray(to) ? to : [to],
        subject,
        html
    };
    if (replyTo) payload.reply_to = replyTo;

    const resp = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
            "Authorization": `Bearer ${env.RESEND_API_KEY}`,
            "Content-Type": "application/json"
        },
        body: JSON.stringify(payload)
    });
    if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        console.error("Resend API error:", resp.status, txt);
        return { ok: false, status: resp.status, error: txt.slice(0, 300) };
    }
    return { ok: true, status: resp.status };
}

async function sendNtfyAlert(env, { title, message, priority = 4, tags = "shopping_cart", clickUrl }) {
    if (!env.NTFY_TOPIC) return { ok: false, skipped: "no_ntfy_topic" };
    const base = (env.NTFY_BASE_URL || "https://ntfy.sh").replace(/\/+$/, "");
    const tagList = Array.isArray(tags) ? tags : String(tags || "shopping_cart").split(",").map(s => s.trim()).filter(Boolean);
    const numPriority = typeof priority === "number" ? priority : (priority === "high" ? 4 : 3);

    // Usar JSON POST a la raíz de ntfy.sh para soportar UTF-8 completo (emojis, tildes y €) sin errores ByteString en Workers
    const bodyObj = {
        topic: String(env.NTFY_TOPIC).trim(),
        title: title || "Nuevo Pedido SiviseCraft",
        message: message || "",
        priority: numPriority,
        tags: tagList
    };
    if (clickUrl) bodyObj.click = clickUrl;

    const resp = await fetch(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bodyObj)
    });
    if (!resp.ok) {
        const txt = await resp.text().catch(() => "");
        console.error("ntfy error:", resp.status, txt);
        return { ok: false, status: resp.status, error: txt.slice(0, 200) };
    }
    return { ok: true, status: resp.status };
}

async function sendTelegramAlert(env, htmlText) {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
        return { ok: false, skipped: "no_telegram_config" };
    }
    const resp = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
            chat_id: env.TELEGRAM_CHAT_ID,
            text: htmlText,
            parse_mode: "HTML",
            disable_web_page_preview: true
        })
    });
    return { ok: resp.ok, status: resp.status };
}

function buildOrderEmailsAndPush(order, verifiedItems, isPaidStripe) {
    const totalStr = formatEurFromCents(order.total_cents);
    const subStr = formatEurFromCents(order.subtotal_cents);
    const shipStr = order.shipping_cents === 0 ? "GRATIS (0,00 €)" : formatEurFromCents(order.shipping_cents);
    const hasDiscount = Number(order.discount_cents || 0) > 0 && Boolean(order.discount_code);
    const discountStr = hasDiscount ? `-${formatEurFromCents(order.discount_cents)}` : "";
    const discountHtmlRow = hasDiscount ? `
                    <tr>
                        <td style="padding:8px 0; color:#15803d; font-weight:700;">Descuento (${order.discount_code})</td>
                        <td style="padding:8px 0; text-align:right; color:#15803d; font-weight:700;">${discountStr}</td>
                    </tr>` : "";
    const itemsHtml = verifiedItems.map(i => `
        <tr>
            <td style="padding:8px 0; border-bottom:1px solid #e2e8f0;">
                <strong>${i.qty}x ${i.name}</strong>${i.meta ? `<br><span style="font-size:12px; color:#64748b;">${i.meta}</span>` : ""}
            </td>
            <td style="padding:8px 0; border-bottom:1px solid #e2e8f0; text-align:right; font-weight:700;">
                ${formatEurFromCents(i.unitAmountCents * i.qty)}
            </td>
        </tr>
    `).join("");

    const bizumBanner = !isPaidStripe ? `
        <div style="background:#fef2f2; border:1.5px solid #f87171; color:#991b1b; padding:14px; border-radius:10px; margin:16px 0; font-size:14px;">
            <strong>⚠️ AVISO IMPORTANTE (PAGO POR BIZUM):</strong><br>
            Este pedido <strong>no se fabricará ni se enviará hasta la confirmación del pago por Bizum</strong> de <strong>${totalStr}</strong> al móvil <strong>654 95 06 45</strong> indicando en el concepto: <strong>${order.order_id}</strong>.
        </div>
    ` : `
        <div style="background:#ecfdf5; border:1.5px solid #34d399; color:#065f46; padding:14px; border-radius:10px; margin:16px 0; font-size:14px;">
            <strong>✅ PAGO CONFIRMADO POR STRIPE:</strong><br>
            Hemos recibido tu pago correctamente. Tu pedido ya está en nuestra cola de impresión 3D en Madrid.
        </div>
    `;

    const customerHtml = `
        <div style="font-family:Inter,Arial,sans-serif; max-width:600px; margin:0 auto; color:#0f172a; background:#ffffff; border:1px solid #e2e8f0; border-radius:14px; overflow:hidden;">
            <div style="background:#0f172a; color:#ffffff; padding:22px 24px;">
                <h1 style="margin:0; font-size:20px;">Sivise<span style="color:#ec4899;">Craft</span> · Pedido ${order.order_id}</h1>
                <p style="margin:6px 0 0; font-size:13px; color:#cbd5e1;">Taller Digital de Impresión 3D en Madrid</p>
            </div>
            <div style="padding:24px;">
                <p style="margin-top:0;">¡Hola <strong>${order.customer_name}</strong>!</p>
                <p>Gracias por confiar en SiviseCraft. Aquí tienes el resumen oficial de tu pedido:</p>
                ${bizumBanner}
                <table style="width:100%; border-collapse:collapse; margin:14px 0; font-size:14px;">
                    ${itemsHtml}
                    <tr>
                        <td style="padding:8px 0; color:#64748b;">Subtotal</td>
                        <td style="padding:8px 0; text-align:right;">${subStr}</td>
                    </tr>
                    <tr>
                        <td style="padding:8px 0; color:#64748b;">Envío (${order.shipping_label})</td>
                        <td style="padding:8px 0; text-align:right;">${shipStr}</td>
                    </tr>
                    ${discountHtmlRow}
                    <tr>
                        <td style="padding:10px 0; font-size:16px; font-weight:800;">TOTAL</td>
                        <td style="padding:10px 0; text-align:right; font-size:16px; font-weight:800; color:#0d9488;">${totalStr}</td>
                    </tr>
                </table>
                <div style="background:#f8fafc; padding:12px 14px; border-radius:10px; font-size:13px; color:#334155;">
                    <strong>Dirección de entrega:</strong><br>
                    ${order.address}<br>
                    Tel: ${order.customer_phone}${order.notes ? `<br><strong>Notas:</strong> ${order.notes}` : ""}
                </div>
                <p style="font-size:12px; color:#64748b; margin-top:20px;">
                    ¿Alguna duda? Responde a este correo o escríbenos por WhatsApp al 654 95 06 45.
                </p>
            </div>
        </div>
    `;

    const statusBadge = isPaidStripe ? "✅ PAGADO (STRIPE)" : "⏳ PENDIENTE DE BIZUM";
    const ownerHtml = `
        <div style="font-family:Inter,Arial,sans-serif; max-width:600px; margin:0 auto; color:#0f172a;">
            <h2>🛒 Nuevo Pedido ${order.order_id} — ${statusBadge}</h2>
            <p><strong>Cliente:</strong> ${order.customer_name} (${order.customer_email} · ${order.customer_phone})</p>
            <p><strong>País / Envío:</strong> ${order.country_code} — ${order.shipping_label} (${shipStr})</p>
            <p><strong>Dirección:</strong> ${order.address}</p>
            ${order.notes ? `<p><strong>Notas:</strong> ${order.notes}</p>` : ""}
            <table style="width:100%; border-collapse:collapse; margin:12px 0;">
                ${itemsHtml}
            </table>
            ${hasDiscount ? `<p style="color:#15803d;"><strong>🏷️ Cupón aplicado:</strong> ${order.discount_code} (${discountStr})</p>` : ""}
            <h3>Total: ${totalStr}</h3>
            <p><a href="https://www.sivisecraft.es/admin">Abrir Panel /admin de SiviseCraft &rarr;</a></p>
        </div>
    `;

    const itemsText = verifiedItems.map(i => `• ${i.qty}x ${i.name}${i.meta ? ` (${i.meta})` : ""}`).join("\n");
    const pushTitle = isPaidStripe
        ? `💰 Pedido PAGADO ${order.order_id} (${totalStr})`
        : `📱 Nuevo Pedido BIZUM ${order.order_id} (${totalStr})`;
    const discountLine = hasDiscount ? `\n🏷️ Cupón: ${order.discount_code} (${discountStr})` : "";
    const pushBody = `Estado: ${statusBadge}\nCliente: ${order.customer_name} (${order.customer_phone})\nPaís: ${order.country_code} | ${order.address}${discountLine}\n\n${itemsText}`;

    return {
        customerSubject: isPaidStripe
            ? `✅ Confirmación de pago y pedido ${order.order_id} — SiviseCraft`
            : `📱 Pedido ${order.order_id} registrado (Pendiente de Bizum) — SiviseCraft`,
        customerHtml,
        ownerSubject: `[SiviseCraft] ${statusBadge} ${order.order_id} — ${totalStr} (${order.customer_name})`,
        ownerHtml,
        pushTitle,
        pushBody,
        pushTags: isPaidStripe ? "moneybag,white_check_mark" : "iphone,hourglass"
    };
}

async function dispatchOrderNotifications(env, order, verifiedItems, isPaidStripe) {
    const content = buildOrderEmailsAndPush(order, verifiedItems, isPaidStripe);
    const tasks = [];

    if (order.customer_email) {
        tasks.push(sendResendEmail(env, {
            to: order.customer_email,
            subject: content.customerSubject,
            html: content.customerHtml,
            replyTo: env.OWNER_EMAIL || undefined
        }));
    }
    if (env.OWNER_EMAIL) {
        tasks.push(sendResendEmail(env, {
            to: env.OWNER_EMAIL,
            subject: content.ownerSubject,
            html: content.ownerHtml,
            replyTo: order.customer_email || undefined
        }));
    }
    if (env.NTFY_TOPIC) {
        tasks.push(sendNtfyAlert(env, {
            title: content.pushTitle,
            message: content.pushBody,
            tags: content.pushTags,
            clickUrl: "https://www.sivisecraft.es/admin"
        }));
    }
    if (env.TELEGRAM_BOT_TOKEN && env.TELEGRAM_CHAT_ID) {
        tasks.push(sendTelegramAlert(env, `<b>${content.pushTitle}</b>\n\n${content.pushBody}\n\n🔗 https://www.sivisecraft.es/admin`));
    }
    return Promise.allSettled(tasks);
}

async function handleCreateOrder(request, env, ctx, corsOrigin) {
    const jsonHeaders = { "Content-Type": "application/json", ...getSecurityHeaders(corsOrigin) };
    try {
        const body = await request.json();
        const { orderId, customer, countryCode, shippingTierLabel, shippingTierId, discountCode, items } = body || {};

        if (!items || !Array.isArray(items) || items.length === 0 || items.length > 30) {
            return new Response(JSON.stringify({ ok: false, error: "INVALID_CART" }), { status: 400, headers: jsonHeaders });
        }

        const verifiedItems = [];
        let subtotalCents = 0;
        for (const item of items) {
            const product = lookupCatalogProduct(item);
            if (!product) {
                return new Response(JSON.stringify({ ok: false, error: "UNKNOWN_PRODUCT" }), { status: 400, headers: jsonHeaders });
            }
            const qty = Number(item.qty);
            if (!Number.isInteger(qty) || qty < 1 || qty > 25) {
                return new Response(JSON.stringify({ ok: false, error: "INVALID_QUANTITY" }), { status: 400, headers: jsonHeaders });
            }
            const unitAmountCents = product.resolveVariantCents ? product.resolveVariantCents(item.meta) : product.baseCents;
            subtotalCents += unitAmountCents * qty;
            verifiedItems.push({ name: product.name, meta: String(item.meta || "").slice(0, 200), qty, unitAmountCents });
        }

        const resolvedCountryCode = String(countryCode || customer?.countryCode || "ES").toUpperCase();
        // El envío gratis se evalúa SIEMPRE sobre el subtotal original SIN descuento
        const verifiedShipping = resolveShippingCents(shippingTierLabel, subtotalCents, shippingTierId, resolvedCountryCode);
        const safeOrderId = await ensureUniqueOrderId(env, orderId);

        let couponEval = { applied: false, valid: true, code: "", discountCents: 0, label: "" };
        if (String(discountCode || "").trim()) {
            couponEval = await evaluateDiscountCode(env, discountCode, subtotalCents, verifiedShipping.cents, resolvedCountryCode);
            if (!couponEval.valid) {
                return new Response(
                    JSON.stringify({ ok: false, error: couponEval.error, message: couponEval.message }),
                    { status: 400, headers: jsonHeaders }
                );
            }
        }
        const discountCents = couponEval.applied ? couponEval.discountCents : 0;
        const totalCents = Math.max(0, subtotalCents + verifiedShipping.cents - discountCents);
        const now = new Date().toISOString();

        const orderRecord = {
            order_id: safeOrderId,
            status: "PENDIENTE_BIZUM",
            payment_method: "bizum",
            customer_name: String(customer?.name || "").slice(0, 120),
            customer_email: String(customer?.email || "").slice(0, 120),
            customer_phone: String(customer?.phone || "").slice(0, 40),
            country_code: resolvedCountryCode.slice(0, 16),
            shipping_label: verifiedShipping.label,
            address: `${customer?.address || ""}, ${customer?.zip || ""} ${customer?.city || ""}`.trim().slice(0, 260),
            notes: String(customer?.notes || "").slice(0, 300),
            items_json: JSON.stringify(verifiedItems),
            subtotal_cents: subtotalCents,
            shipping_cents: verifiedShipping.cents,
            discount_code: couponEval.applied ? couponEval.code : "",
            discount_cents: discountCents,
            coupon_redeemed: couponEval.applied ? 1 : 0,
            total_cents: totalCents,
            stripe_session_id: "",
            created_at: now,
            updated_at: now
        };

        await persistOrderRecord(env, orderRecord);

        if (couponEval.applied && env.DB) {
            await env.DB.prepare("UPDATE discount_codes SET used_count = used_count + 1 WHERE code = ?")
                .bind(couponEval.code)
                .run();
        }

        const notifyTask = dispatchOrderNotifications(env, orderRecord, verifiedItems, false).catch(console.error);
        if (ctx && typeof ctx.waitUntil === "function") {
            ctx.waitUntil(notifyTask);
        } else {
            await notifyTask;
        }

        return new Response(JSON.stringify({
            ok: true,
            orderId: safeOrderId,
            discountCode: orderRecord.discount_code,
            discountCents,
            totalCents,
            stored: Boolean(env.DB)
        }), { status: 200, headers: jsonHeaders });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), { status: 500, headers: jsonHeaders });
    }
}

async function verifyStripeWebhookSignature(payloadText, sigHeader, secret) {
    if (!sigHeader || !secret) return false;
    const parts = Object.fromEntries(sigHeader.split(",").map(p => p.split("=")));
    const timestamp = parts.t;
    const expectedSig = parts.v1;
    if (!timestamp || !expectedSig) return false;

    const encoder = new TextEncoder();
    const key = await crypto.subtle.importKey(
        "raw",
        encoder.encode(secret),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
    );
    const sigBuf = await crypto.subtle.sign("HMAC", key, encoder.encode(`${timestamp}.${payloadText}`));
    const computedHex = Array.from(new Uint8Array(sigBuf)).map(b => b.toString(16).padStart(2, "0")).join("");
    return computedHex === expectedSig;
}

async function handleStripeWebhook(request, env, ctx) {
    const rawBody = await request.text();
    const sigHeader = request.headers.get("Stripe-Signature");

    if (env.STRIPE_WEBHOOK_SECRET) {
        const valid = await verifyStripeWebhookSignature(rawBody, sigHeader, env.STRIPE_WEBHOOK_SECRET);
        if (!valid) {
            return new Response(JSON.stringify({ ok: false, error: "INVALID_SIGNATURE" }), { status: 400 });
        }
    }

    let event;
    try {
        event = JSON.parse(rawBody);
    } catch {
        return new Response(JSON.stringify({ ok: false, error: "INVALID_JSON" }), { status: 400 });
    }

    if (event?.type === "checkout.session.completed") {
        const session = event.data?.object || {};
        const orderId = session.metadata?.order_id || "";
        const now = new Date().toISOString();

        if (env.DB && orderId) {
            await ensureTables(env.DB);
            const existing = await env.DB.prepare("SELECT * FROM orders WHERE order_id = ?").bind(orderId).first();
            if (existing) {
                if (existing.discount_code && !Number(existing.coupon_redeemed)) {
                    await env.DB.prepare("UPDATE discount_codes SET used_count = used_count + 1 WHERE code = ?")
                        .bind(existing.discount_code).run();
                }
                await env.DB.prepare("UPDATE orders SET status = 'PAGADO_STRIPE', coupon_redeemed = CASE WHEN discount_code != '' THEN 1 ELSE coupon_redeemed END, updated_at = ? WHERE order_id = ?")
                    .bind(now, orderId).run();
                const verifiedItems = (() => { try { return JSON.parse(existing.items_json || "[]"); } catch { return []; } })();
                const updatedOrder = { ...existing, status: "PAGADO_STRIPE", coupon_redeemed: existing.discount_code ? 1 : existing.coupon_redeemed, updated_at: now };
                const notifyTask = dispatchOrderNotifications(env, updatedOrder, verifiedItems, true).catch(console.error);
                if (ctx && typeof ctx.waitUntil === "function") ctx.waitUntil(notifyTask);
            }
        }
    }

    return new Response(JSON.stringify({ received: true }), { status: 200, headers: { "Content-Type": "application/json" } });
}

async function handleAdminOrderStatus(request, env, url, corsOrigin) {
    const jsonHeaders = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "X-Robots-Tag": "noindex, nofollow",
        ...getSecurityHeaders(corsOrigin)
    };
    const adminKey = (env.ADMIN_KEY || "").trim();
    const providedKey = request.headers.get("X-Admin-Key") || url.searchParams.get("key");
    if (!adminKey || !providedKey || providedKey !== adminKey) {
        return new Response(JSON.stringify({ ok: false, error: "UNAUTHORIZED" }), { status: 401, headers: jsonHeaders });
    }

    try {
        const { order_id, status } = await request.json();
        const allowedStatuses = new Set(["PENDIENTE_BIZUM", "PAGADO_BIZUM", "PAGADO_STRIPE", "EN_IMPRESION", "ENVIADO", "CANCELADO"]);
        if (!order_id || !allowedStatuses.has(status)) {
            return new Response(JSON.stringify({ ok: false, error: "INVALID_PARAMS" }), { status: 400, headers: jsonHeaders });
        }
        if (env.DB) {
            await ensureTables(env.DB);
            const existing = await env.DB.prepare("SELECT status, discount_code, coupon_redeemed FROM orders WHERE order_id = ?")
                .bind(order_id).first();
            const now = new Date().toISOString();

            if (existing && existing.discount_code) {
                const isRedeemed = Number(existing.coupon_redeemed || 0) === 1;
                if (status === "CANCELADO" && isRedeemed) {
                    await env.DB.prepare("UPDATE discount_codes SET used_count = CASE WHEN used_count > 0 THEN used_count - 1 ELSE 0 END WHERE code = ?")
                        .bind(existing.discount_code).run();
                    await env.DB.prepare("UPDATE orders SET status = ?, coupon_redeemed = 0, updated_at = ? WHERE order_id = ?")
                        .bind(status, now, order_id).run();
                } else if (status !== "CANCELADO" && existing.status === "CANCELADO" && !isRedeemed) {
                    await env.DB.prepare("UPDATE discount_codes SET used_count = used_count + 1 WHERE code = ?")
                        .bind(existing.discount_code).run();
                    await env.DB.prepare("UPDATE orders SET status = ?, coupon_redeemed = 1, updated_at = ? WHERE order_id = ?")
                        .bind(status, now, order_id).run();
                } else {
                    await env.DB.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ?")
                        .bind(status, now, order_id).run();
                }
            } else {
                await env.DB.prepare("UPDATE orders SET status = ?, updated_at = ? WHERE order_id = ?")
                    .bind(status, now, order_id).run();
            }
        }
        return new Response(JSON.stringify({ ok: true, order_id, status }), { status: 200, headers: jsonHeaders });
    } catch (err) {
        return new Response(JSON.stringify({ ok: false, error: err.message }), { status: 500, headers: jsonHeaders });
    }
}

async function handleAdminTestNotifications(request, env, url, corsOrigin) {
    const jsonHeaders = {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        ...getSecurityHeaders(corsOrigin)
    };
    const adminKey = (env.ADMIN_KEY || "").trim();
    const providedKey = request.headers.get("X-Admin-Key") || url.searchParams.get("key");
    if (!adminKey || !providedKey || providedKey !== adminKey) {
        return new Response(JSON.stringify({ ok: false, error: "UNAUTHORIZED" }), { status: 401, headers: jsonHeaders });
    }

    const [ntfyRes, resendRes] = await Promise.all([
        sendNtfyAlert(env, {
            title: "🔔 Prueba SiviseCraft (OK · 22,00 €)",
            message: "¡Notificación push UTF-8 conectada correctamente en Cloudflare Workers!",
            tags: "white_check_mark,tada",
            clickUrl: "https://www.sivisecraft.es/admin"
        }),
        env.OWNER_EMAIL ? sendResendEmail(env, {
            to: env.OWNER_EMAIL,
            subject: "✅ Prueba de Correo Automático — SiviseCraft",
            html: "<p>¡Hola Víctor! Si ves este correo, <strong>Resend</strong> está enviando correctamente desde tu Cloudflare Worker de SiviseCraft.</p>"
        }) : Promise.resolve({ ok: false, skipped: "no_owner_email" })
    ]);

    return new Response(JSON.stringify({ ok: true, ntfy: ntfyRes, resend: resendRes }), { status: 200, headers: jsonHeaders });
}
