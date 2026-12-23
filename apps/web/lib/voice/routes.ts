// Authenticated session creation and ticket renewal. User provider credentials are device-only.
import { heldContacts } from "@earshot/agent/held";
import {
  containsKeyShape,
  type PolicySnapshot,
  type PolicyVersion,
  type ProviderModel,
  type SessionProviders,
  signPolicySnapshot,
} from "@earshot/core";
import { readApprovalPolicy, schema } from "@earshot/db";
import { and, eq } from "drizzle-orm";
import type { Mode } from "../auth/config";
import { consumeRateLimit, type RateLimitRule } from "../auth/throttle";
import type { TenantTx, withViewerTenant } from "../auth/viewer";
import type { Viewer } from "../auth/viewer-core";
import type { AppDb } from "../db/types";
import { type Logger, type RequestLogger, requestLogger } from "../log";
import {
  readSessionConfig,
  type SessionConfig,
  SessionConfigError,
  type SessionEnv,
} from "./config";
import { loadContactValues, loadCrmEntities } from "./crm-rows";
import { sessionEntities, startEntityBudget } from "./entities";
import { noStoreJson, readJsonBody, refusal, refuseCrossSite, serverError } from "./http";
import { accountFamilyCount, rankEntities, STAGE_KEYTERMS, sessionKeyterms } from "./keyterms";
import { issueTicket, sessionSocketUrl } from "./tickets";
import type { CreateSessionResponse, SessionKeyterms, SessionTicketResponse } from "./types";

export type VoiceRouteDeps = {
  /** The owner connection, for the rate-limit counters. */
  db: AppDb;
  /** Runs work in a transaction pinned to the viewer's workspace and user, under RLS. */
  withViewerTenant: typeof withViewerTenant;
  /** Where EARSHOT_SESSION_TICKET_SECRET and EDGE_PUBLIC_URL come from: the Worker's environment. */
  env: SessionEnv;
  /** A redacting logger (lib/log.ts). Each request wraps it to redact its own secrets too. */
  log: Logger;
  now: () => Date;
  /** `development` under `next dev` only. Outside it, the session configuration is required. */
  mode: Mode;
  /** On in production, off under `next dev`, like the key routes' limits (docs/adr/0021). */
  rateLimit: boolean;
};

const TEN_MINUTES = 10 * 60 * 1000;

/**
 * The routes' rate limits (targets), counted in Postgres by `consumeRateLimit`, on counters of
 * their own: minting doesn't share the key checks' budget, and they don't share its.
 */
export const VOICE_LIMITS = {
  /** New sessions per user. */
  sessionsPerUser: { max: 20, windowMs: TEN_MINUTES },
  /**
   * Fresh tickets per user. Not in the spec: a generous cap, since a client on a flaky network
   * asks for one on every reconnect, but each ticket is a signed credential, so there is one.
   */
  ticketsPerUser: { max: 120, windowMs: TEN_MINUTES },
} as const satisfies Record<string, RateLimitRule>;

/** `{ mode, engine, providers, selectedAccountId }` needs well under this. */
const MAX_SESSION_BODY_BYTES = 2048;
/** Provider ids as the session records them, for example `assemblyai` or `anthropic`. */
const PROVIDER_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Model ids, for example `universal-streaming-english` or `openai/gpt-oss-120b`. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;
/**
 * 24 or more letters and digits in a row. Model and provider ids are short words joined by
 * separators; a run this long that mixes letters and digits is an opaque token, such as a
 * Deepgram or AssemblyAI key pasted into the wrong field, which no key pattern would recognize.
 */
const LONG_RUN = /[A-Za-z0-9]{24,}/g;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `POST /api/sessions`: starts a debrief. In order: same-site only (403), the session
 * configuration must be usable (500 otherwise, with the reason in the log), the body must be
 * `{ mode: "debrief", engine: "cascaded", providers, selectedAccountId? }` (400), and the user
 * must be under 20 new sessions in 10 minutes (429). Then, in one tenant transaction, it reads the
 * workspace's CRM rows, ranks them (lib/voice/keyterms.ts), inserts the session's row with its
 * focus account (Phase 5 WP3), and signs the first ticket, which carries how and when the viewer
 * signed in. Answers 201 with `CreateSessionResponse`: the selected account, if it's a company
 * among the session's entities, is its `focusEntityId`, and each contact and deal carries its
 * company's id as `parentId` (Phase 4 WP8). From Phase 5 WP11 it also reads the workspace's
 * approval policy in the same transaction and signs it for the new session (`policy`), which the
 * client sends in `start`.
 */
export async function createSessionRoute(
  viewer: Viewer,
  request: Request,
  deps: VoiceRouteDeps,
): Promise<Response> {
  const log = requestLogger(deps.log);
  try {
    const refused = refuseCrossSite(request);
    if (refused) return refused;
    const config = readConfig(deps, log);
    if (!config) return serverError();
    const body = await readCreateSession(request);
    if (body instanceof Response) return body;
    const limited = await checkLimits(deps, log, "session create", "new sessions", [
      {
        scope: "user",
        key: `session-create|user:${viewer.user.id}`,
        rule: VOICE_LIMITS.sessionsPerUser,
      },
    ]);
    if (limited) return limited;

    const created = await deps.withViewerTenant(async (tx) => {
      const { sessions } = schema;
      // The workspace's approval policy as it stands now (Phase 5 WP11): this session keeps it,
      // and a later change applies from the next session. It rides in `start`, so it counts
      // against the message's bytes before the entities do.
      const policy = sessionPolicy(await readApprovalPolicy(tx), log);
      const rows = await loadCrmEntities(tx, viewer.workspaceId, body.selectedAccountId);
      const ranked = rankEntities(rows, body.selectedAccountId);
      const entities = sessionEntities(ranked.all, startEntityBudget(body.providers, policy));
      const contactValues = await loadContactValues(
        tx,
        viewer.workspaceId,
        entities.flatMap(({ id, kind }) => (kind === "contact" ? [id] : [])),
      );
      const account = ranked.account;
      // `start` refuses a focus outside its entities, so the account counts only if it's there.
      const focusEntityId =
        account && entities.some((entity) => entity.id === account.id) ? account.id : null;
      const [row] = await tx
        .insert(sessions)
        .values({
          workspaceId: viewer.workspaceId,
          userId: viewer.user.id,
          mode: "debrief",
          engine: "cascaded",
          providers: body.providers,
          focusEntityId,
        })
        .returning({ id: sessions.id });
      if (!row) throw new Error("the session row wasn't written");
      // Signed inside the transaction, so a failure here leaves no session behind.
      const ticket = await issueTicket(config.ticketSecret, {
        sessionId: row.id,
        userId: viewer.user.id,
        workspaceId: viewer.workspaceId,
        now: deps.now(),
        signIn: signInOf(viewer),
      });
      log.addSecret(ticket.ticket);
      return {
        sessionId: row.id,
        ticket,
        entities,
        focusEntityId,
        keyterms: sessionKeyterms(
          ranked.keytermSources,
          accountFamilyCount(ranked),
          STAGE_KEYTERMS,
        ),
        policy: policy ? await signedPolicy(config.ticketSecret, policy, row.id, log) : null,
        held: await heldContacts(row.id, contactValues),
      };
    }, viewer);

    log.info("session created", {
      entities: created.entities.length,
      focus: created.focusEntityId !== null,
      keyterms: counts(created.keyterms),
      policyVersion: created.policy?.version ?? null,
    });
    const answer: CreateSessionResponse = {
      sessionId: created.sessionId,
      ticket: created.ticket.ticket,
      ticketExpiresAt: created.ticket.expiresAt.toISOString(),
      edgeUrl: sessionSocketUrl(config.edgeOrigin, created.sessionId),
      entities: created.entities,
      focusEntityId: created.focusEntityId,
      keyterms: created.keyterms,
      policy: created.policy,
      held: created.held,
    };
    return noStoreJson(201, answer);
  } catch (error) {
    log.error("session create failed", { error });
    return serverError();
  }
}

/**
 * `POST /api/sessions/:id/ticket`: a fresh ticket for reconnecting to a session, since each ticket
 * opens one socket. Same-site only (403); configuration as above (500); at most 120 tickets per
 * user in 10 minutes (429). The session must be the viewer's own (404 otherwise, and the same 404
 * for one that doesn't exist) and must not be sealed (409 `session_ended`). An ended session that
 * isn't sealed still gets one (Phase 5 WP3): SessionDO takes the tray's reviews until it seals, so
 * a socket that drops after `end` can come back for them.
 */
export async function sessionTicketRoute(
  viewer: Viewer,
  request: Request,
  sessionId: string,
  deps: VoiceRouteDeps,
): Promise<Response> {
  const log = requestLogger(deps.log);
  try {
    const refused = refuseCrossSite(request);
    if (refused) return refused;
    const config = readConfig(deps, log);
    if (!config) return serverError();
    const id = canonicalUuid(sessionId);
    if (!id) return notFound();
    const limited = await checkLimits(deps, log, "session ticket", "reconnects", [
      {
        scope: "user",
        key: `session-ticket|user:${viewer.user.id}`,
        rule: VOICE_LIMITS.ticketsPerUser,
      },
    ]);
    if (limited) return limited;

    const state = await deps.withViewerTenant((tx) => sessionState(tx, viewer, id), viewer);
    if (state === "missing") return notFound();
    if (state === "sealed") return sessionEnded();
    const ticket = await issueTicket(config.ticketSecret, {
      sessionId: id,
      userId: viewer.user.id,
      workspaceId: viewer.workspaceId,
      now: deps.now(),
      signIn: signInOf(viewer),
    });
    log.addSecret(ticket.ticket);
    log.info("session ticket issued");
    const answer: SessionTicketResponse = {
      sessionId: id,
      ticket: ticket.ticket,
      ticketExpiresAt: ticket.expiresAt.toISOString(),
      edgeUrl: sessionSocketUrl(config.edgeOrigin, id),
    };
    return noStoreJson(200, answer);
  } catch (error) {
    log.error("session ticket failed", { error });
    return serverError();
  }
}

/** The session configuration, or undefined after logging why it can't be used. */
function readConfig(deps: VoiceRouteDeps, log: Logger): SessionConfig | undefined {
  try {
    return readSessionConfig(deps.env, deps.mode);
  } catch (error) {
    if (!(error instanceof SessionConfigError)) throw error;
    // Fixed text that names the variable and the fix, and never quotes a value.
    log.error(`session routes unavailable: ${error.message}`);
    return undefined;
  }
}

type CreateSessionBody = { providers: SessionProviders; selectedAccountId: string | undefined };

/**
 * The body of `POST /api/sessions`, checked strictly: no other fields, and provider and model
 * ids of a plain shape with nothing in them shaped like a key, since the session's row stores
 * them. Nothing from the body is ever quoted back.
 */
async function readCreateSession(request: Request): Promise<CreateSessionBody | Response> {
  const invalid = () =>
    refusal(
      400,
      "invalid_request",
      'Send { "mode": "debrief", "engine": "cascaded", "providers": { "speechToText", "llm" } } as JSON.',
    );
  const body = await readJsonBody(request, MAX_SESSION_BODY_BYTES);
  if (!isRecord(body) || !hasOnlyKeys(body, ["mode", "engine", "providers", "selectedAccountId"])) {
    return invalid();
  }
  if (body.mode !== "debrief" || body.engine !== "cascaded") return invalid();
  const providers = readProviders(body.providers);
  if (!providers) return invalid();
  const { selectedAccountId } = body;
  if (selectedAccountId === undefined || selectedAccountId === null) {
    return { providers, selectedAccountId: undefined };
  }
  const account = typeof selectedAccountId === "string" ? canonicalUuid(selectedAccountId) : null;
  return account ? { providers, selectedAccountId: account } : invalid();
}

/** A cascaded debrief's providers: a speech-to-text model and an LLM, and nothing else. */
function readProviders(value: unknown): SessionProviders | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ["speechToText", "llm"])) return undefined;
  const speechToText = readProviderModel(value.speechToText);
  const llm = readProviderModel(value.llm);
  return speechToText && llm ? { speechToText, llm } : undefined;
}

function readProviderModel(value: unknown): ProviderModel | undefined {
  if (!isRecord(value) || !hasOnlyKeys(value, ["provider", "model"])) return undefined;
  const { provider, model } = value;
  if (typeof provider !== "string" || !PROVIDER_NAME.test(provider)) return undefined;
  if (typeof model !== "string" || !MODEL_NAME.test(model)) return undefined;
  for (const id of [provider, model]) {
    if (containsKeyShape(id) || looksLikeToken(id)) return undefined;
  }
  return { provider, model };
}

function looksLikeToken(id: string): boolean {
  return (id.match(LONG_RUN) ?? []).some((run) => /[0-9]/.test(run) && /[A-Za-z]/.test(run));
}

/**
 * Whether the session is the viewer's, and open, ended (not sealed yet), or sealed. Another
 * member's session in the same workspace is as missing as another workspace's, which row-level
 * security already hides.
 */
async function sessionState(
  tx: TenantTx,
  viewer: Viewer,
  sessionId: string,
): Promise<"open" | "ended" | "sealed" | "missing"> {
  const { sessions } = schema;
  const [row] = await tx
    .select({ userId: sessions.userId, endedAt: sessions.endedAt, sealedAt: sessions.sealedAt })
    .from(sessions)
    .where(and(eq(sessions.workspaceId, viewer.workspaceId), eq(sessions.id, sessionId)))
    .limit(1);
  if (!row || row.userId !== viewer.user.id) return "missing";
  if (row.sealedAt !== null) return "sealed";
  return row.endedAt === null ? "open" : "ended";
}

/** How and when the viewer's web session signed in, for the ticket's `am` and `sat` claims. */
function signInOf(viewer: Viewer): { method: Viewer["session"]["signInMethod"]; at: Date } {
  return { method: viewer.session.signInMethod, at: viewer.session.createdAt };
}

/**
 * The policy a new session takes (Phase 5 WP11): the workspace's latest version, or none when it
 * has none, when that version approves nothing, or when its stored rules no longer parse, which
 * is logged. No policy is the safe side: every proposal waits for the rep.
 */
function sessionPolicy(
  stored: Awaited<ReturnType<typeof readApprovalPolicy>>,
  log: Logger,
): PolicyVersion | null {
  if (stored === null) return null;
  if (stored === "invalid") {
    log.error("approval policy unreadable: its rules don't parse, so this session applies none");
    return null;
  }
  if (stored.rules.autoApprove.length === 0) return null;
  return { id: stored.id, version: stored.version, rules: stored.rules };
}

/**
 * The policy signed for session `sessionId` with the ticket secret (`signPolicySnapshot`), for the
 * client to carry in `start`. The socket refuses a `start` holding anything shaped like a key, and
 * a signature is random base64url, so about one in 100,000 could happen to look like one; the
 * writer refuses key-shaped rule ids, and they're checked here again, so a stored policy can never
 * stop sessions from starting. Either way that session gets no policy instead of failing to start,
 * and every proposal waits for the rep.
 */
async function signedPolicy(
  ticketSecret: string,
  policy: PolicyVersion,
  sessionId: string,
  log: Logger,
): Promise<PolicySnapshot | null> {
  const snapshot = await signPolicySnapshot(ticketSecret, policy, sessionId);
  const strings = [
    snapshot.sig,
    ...snapshot.rules.autoApprove.flatMap((rule) => [rule.id, ...rule.alwaysReview]),
  ];
  if (strings.some(containsKeyShape)) {
    log.warn("approval policy left out of a session: something in it is shaped like a key");
    return null;
  }
  return snapshot;
}

type LimitBucket = { scope: "user" | "ip"; key: string; rule: RateLimitRule };

/**
 * Counts this request against each bucket in turn, and answers 429, with Retry-After, at the
 * first that's full. Off under `next dev`. The counters' keys hold a user id or an address, never
 * a key or an email.
 */
async function checkLimits(
  deps: VoiceRouteDeps,
  log: RequestLogger,
  label: string,
  what: string,
  buckets: readonly LimitBucket[],
): Promise<Response | null> {
  if (!deps.rateLimit) return null;
  const now = deps.now().getTime();
  for (const { scope, key, rule } of buckets) {
    const decision = await consumeRateLimit(deps.db, key, rule, now);
    if (decision.allowed) continue;
    log.warn(`${label} refused: too many requests`, { scope });
    const minutes = Math.ceil(decision.retryAfterSeconds / 60);
    return refusal(
      429,
      "too_many_requests",
      `Too many ${what}. Try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
      { retryAfterSeconds: decision.retryAfterSeconds },
      { "retry-after": String(decision.retryAfterSeconds) },
    );
  }
  return null;
}

function notFound(): Response {
  return refusal(404, "not_found", "That session doesn't exist, or it isn't yours.");
}

function sessionEnded(): Response {
  return refusal(409, "session_ended", "That session has ended. Start a new one.");
}

function counts(keyterms: SessionKeyterms): Record<keyof SessionKeyterms, number> {
  return { assemblyai: keyterms.assemblyai.length, deepgram: keyterms.deepgram.length };
}

/** A UUID in the lowercase form Postgres returns, or null. */
function canonicalUuid(value: string): string | null {
  return UUID.test(value) ? value.toLowerCase() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}
