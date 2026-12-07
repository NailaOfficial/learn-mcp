import { env } from "cloudflare:workers";
import { z } from "zod";
import type { CompanyEvents, Subscription } from "./company-events";
import { MAX_FAILURES } from "./company-events";
import { getDb, lookupTier, pgCode } from "./db";
import { decodeEventCursor, mayReceive, readEvents, type Occurrence } from "./events";
import { postSigned, parseSecret, type Fetcher } from "./event-webhooks";
import { lookupRole } from "./identity";
import { tenantObjectName, type TenantEnvelope } from "./tenant";

/**
 * Step 15: delivering events to webhook subscribers, through a Queue.
 *
 * Flow: a tool commits an order (and its events, in the same transaction), THEN sends one small
 * message to the events queue: "company X has new events". The queue consumer below wakes up,
 * asks the company's CompanyEvents object who is subscribed, and for each subscriber:
 *   1. re-checks the subscriber's CURRENT role in D1 (a removed person, or an admin demoted to
 *      member, stops receiving: the subscription is terminated, not just skipped);
 *   2. reads that subscriber's events from the outbox, strictly after the subscriber's cursor;
 *   3. sends them one by one, signed, oldest first, and moves the cursor after each success.
 *
 * Delivery is at least once. The queue may deliver a message twice, or retry after a failure, and
 * a receiver may see an event twice if its acknowledgement was lost. That is safe because the
 * receiver deduplicates on the webhook-id, which is the event ID. The outbox is the source of
 * truth: the message carries no event data, so a lost or duplicated message loses nothing.
 */

const MessageSchema = z.object({
  kind: z.literal("events_ready"),
  envelope: z.object({ orgId: z.string().min(1).max(64), userId: z.string().min(1).max(64), requestId: z.string().min(1).max(64) }),
});
export type EventsMessage = z.infer<typeof MessageSchema>;

/** Sends one message. In production this is env.EVENTS.send; tests pass their own. */
export type EventsSender = (message: EventsMessage) => Promise<void>;
export const sendEvents: EventsSender = async (message) => {
  const queue = (env as unknown as { EVENTS: Queue<EventsMessage> }).EVENTS;
  await queue.send(message, { contentType: "json" });
};

/**
 * Called by a tool AFTER its transaction committed. It never throws: if the queue is down the events
 * are still in the outbox, so poll and list_recent_events have them and the next message delivers them.
 */
export async function announceEvents(who: TenantEnvelope, send: EventsSender = sendEvents): Promise<void> {
  try {
    await send({ kind: "events_ready", envelope: { orgId: who.orgId, userId: who.userId, requestId: who.requestId } });
  } catch {
    console.warn("events message not sent; the events stay in the outbox", { orgId: who.orgId, requestId: who.requestId });
  }
}

export function companyEvents(orgId: string): DurableObjectStub<CompanyEvents> {
  const ns = (env as unknown as { COMPANY_EVENTS: DurableObjectNamespace<CompanyEvents> }).COMPANY_EVENTS;
  // Company-wide object: the name comes from the tenant helper (company scope ignores the user part).
  return ns.get(ns.idFromName(tenantObjectName({ orgId, userId: "company" }, "company")));
}

export type DeliveryDeps = {
  authDb: D1Database;
  doFetch: Fetcher;
  stub: (orgId: string) => DurableObjectStub<CompanyEvents>;
};
export const realDeliveryDeps = (): DeliveryDeps => ({ authDb: env.AUTH_DB, doFetch: (url, init) => fetch(url, init), stub: companyEvents });

/** The webhook body is the occurrence itself: eventId, name, timestamp, data, cursor. */
const bodyOf = (o: Occurrence) => JSON.stringify({ eventId: o.eventId, name: o.name, timestamp: o.timestamp, data: o.data, cursor: o.cursor });

const PER_SUBSCRIBER = 25;

export type DeliveryReport = { delivered: number; terminated: number; failed: number };

/** What to do for one subscriber. Returns what happened; never throws for a receiver problem. */
async function deliverTo(sub: Subscription, orgId: string, requestId: string, deps: DeliveryDeps): Promise<{ delivered: number; terminated: boolean; failed: boolean }> {
  const company = deps.stub(orgId);

  // Authority at run time: the person may have been removed or demoted since they subscribed.
  const role = await lookupRole(deps.authDb, sub.principal, orgId);
  if (!mayReceive(sub.name, role)) {
    await company.terminate(sub.id);
    console.warn("subscription terminated: no longer allowed", { orgId, requestId, subscriptionId: sub.id, role: role ?? "removed" });
    return { delivered: 0, terminated: true, failed: false };
  }

  const secret = parseSecret(sub.secret);
  if (!secret) {
    await company.terminate(sub.id);
    return { delivered: 0, terminated: true, failed: false };
  }

  const db = getDb((await lookupTier(orgId)).dbBinding);
  const { events } = await readEvents(db, orgId, { names: [sub.name], afterSeq: sub.cursor, limit: PER_SUBSCRIBER });
  let delivered = 0;
  for (const occurrence of events) {
    const sent = await postSigned(deps.doFetch, sub.url, secret, { id: occurrence.eventId, subscriptionId: sub.id, body: bodyOf(occurrence) });
    if (!sent.ok) {
      // Stop here: events go out in order, so the next one must wait for this one.
      const dropped = await company.failed(sub.id, sent.reason);
      if (dropped) console.warn("subscription dropped after repeated failures", { orgId, subscriptionId: sub.id, reason: sent.reason, max: MAX_FAILURES });
      return { delivered, terminated: dropped, failed: !dropped };
    }
    await company.delivered(sub.id, decodeEventCursor(occurrence.cursor) ?? sub.cursor);
    delivered++;
  }
  return { delivered, terminated: false, failed: false };
}

/**
 * Delivers every waiting event of one company to every live subscriber. Throws when at least one
 * receiver failed, so the queue tries the message again later (the cursors make a retry send only what is left).
 */
export async function deliverCompanyEvents(who: TenantEnvelope, deps: DeliveryDeps = realDeliveryDeps()): Promise<DeliveryReport> {
  const subs = await deps.stub(who.orgId).active();
  const report: DeliveryReport = { delivered: 0, terminated: 0, failed: 0 };
  for (const sub of subs) {
    const r = await deliverTo(sub, who.orgId, who.requestId, deps);
    report.delivered += r.delivered;
    if (r.terminated) report.terminated++;
    if (r.failed) report.failed++;
  }
  return report;
}

export class DeliveryRetry extends Error {}

/** One message. A message that can never be understood is dropped; a receiver that failed asks for a retry. */
export async function processEventsMessage(raw: unknown, deps: DeliveryDeps = realDeliveryDeps()): Promise<"done" | "dropped"> {
  const parsed = MessageSchema.safeParse(raw);
  if (!parsed.success) {
    console.error("events message dropped: not a valid events_ready");
    return "dropped";
  }
  const report = await deliverCompanyEvents(parsed.data.envelope, deps);
  if (report.failed > 0) throw new DeliveryRetry(`${report.failed} receiver(s) did not accept the events`);
  return "done";
}

/** The dead-letter queue: nobody is waiting, and the outbox still has every event, so this only says so. */
export async function recordEventsDeadLetter(raw: unknown): Promise<"done" | "dropped"> {
  const parsed = MessageSchema.safeParse(raw);
  if (!parsed.success) return "dropped";
  console.error("events delivery gave up for now; events stay in the outbox and go out with the next message", {
    orgId: parsed.data.envelope.orgId,
    requestId: parsed.data.envelope.requestId,
  });
  return "done";
}

/** The Worker's queue() entry point for the events queue. */
export async function handleEventsQueue(batch: MessageBatch<unknown>, deps: DeliveryDeps = realDeliveryDeps()): Promise<void> {
  const dead = batch.queue.endsWith("-dlq");
  for (const message of batch.messages) {
    try {
      await (dead ? recordEventsDeadLetter(message.body) : processEventsMessage(message.body, deps));
      message.ack();
    } catch (error) {
      console.error("events message failed, will retry", { code: pgCode(error) ?? (error instanceof DeliveryRetry ? "receiver" : "none"), attempts: message.attempts });
      message.retry({ delaySeconds: Math.min(300, 10 * 2 ** (message.attempts - 1)) });
    }
  }
}
