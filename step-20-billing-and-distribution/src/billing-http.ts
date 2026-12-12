import { env } from "cloudflare:workers";
import { applyStripeEvent, verifyStripeSignature, type StripeEvent } from "./billing";

/**
 * Stripe's webhook and the two pages Stripe sends the person back to (step 20).
 *
 * POST /stripe/webhook is public (Stripe has no Better Auth token), so its only protection is Stripe's signature, checked on
 * the RAW body before anything is parsed. Without a valid signature nothing happens. The plan changes here and nowhere else.
 */

const MAX_BODY = 512 * 1024;

export async function handleStripeWebhook(request: Request): Promise<Response> {
  const secret = (env as unknown as { STRIPE_WEBHOOK_SECRET?: string }).STRIPE_WEBHOOK_SECRET;
  if (!secret) return Response.json({ error: "webhook_not_configured" }, { status: 503 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return Response.json({ error: "too_large" }, { status: 413 });
  if (!(await verifyStripeSignature(raw, request.headers.get("stripe-signature"), secret))) {
    console.warn("stripe webhook refused: bad signature");
    return Response.json({ error: "bad_signature" }, { status: 400 });
  }
  let event: StripeEvent;
  try {
    const parsed = JSON.parse(raw) as StripeEvent;
    if (typeof parsed.id !== "string" || typeof parsed.type !== "string" || typeof parsed.created !== "number" || typeof parsed.data?.object !== "object" || parsed.data.object === null) throw new Error("shape");
    event = parsed;
  } catch {
    return Response.json({ error: "bad_event" }, { status: 400 });
  }
  try {
    const result = await applyStripeEvent(event);
    // Log the event ID and what happened, never the payload (it holds customer details).
    console.log(JSON.stringify({ event: "stripe_event", id: event.id, type: event.type, result }));
    // 2xx tells Stripe "got it, don't retry". An unknown company is ours to look at, not something a retry would fix.
    return Response.json({ received: true, result });
  } catch (error) {
    console.error("stripe event failed", { id: event.id, type: event.type });
    // 5xx: Stripe retries later, and the event-ID check makes the retry safe.
    return Response.json({ error: "temporarily_unavailable" }, { status: 500 });
  }
}

const page = (title: string, body: string) =>
  new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:4rem auto;padding:0 1rem"><h1>${title}</h1><p>${body}</p>`,
    { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } },
  );

export const billingSuccessPage = () => page("Thank you", "Your payment went to Stripe. Your plan changes when Stripe confirms it, usually within a minute. Go back to the chat and ask for your plan.");
export const billingCancelPage = () => page("No payment taken", "You left the payment page, so nothing was charged and your plan did not change. Go back to the chat if you want to try again.");
