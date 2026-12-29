/** A single paired dispatch experiment. All amounts are integer microdollars,
 * rounded up per request at operator-supplied USD per million token rates.
 * Reserve a full context at the highest input rate before each provider request.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { DispatchStudy } from "../host/dispatch-study.ts";
import { classifyFailure, serverRetryAfterMs } from "../host/transient.ts";
import { pinModelRoute } from "../host/summary-route.ts";
import { createClient, type ProviderProfile } from "../host/provider.ts";
import { meteredTokens } from "../host/usage.ts";
import { runEpisode } from "../host/scenario.ts";
import { fakeModel } from "../host/testing/fake-model.ts";
import { campaign, type Execute, type Experiment } from "./campaign.ts";
import type { ModelCall } from "./cache.ts";
import { digest } from "./corpus.ts";
import { emptyUse, metered } from "./runner.ts";
import { episodeInputs } from "./root-suite.ts";
import { say } from "./subjects.ts";

type Prices = Record<"input" | "output" | "read" | "write", number>;
export type PairPlan = Pick<Experiment, "model" | "roots" | "limits" | "gate"> & { rates: Prices };
const output = "/home/box/work/result.txt";
const tools = ["read_file", "write_file", "Fork"];
const strategy = "dispatch-advice";
const baseline = "observe";
const candidate = "advise";

function validate(plan: PairPlan, profile: ProviderProfile) {
  if (profile.model !== plan.model) throw Error("unexpected model");
  const { input, read, write, output } = plan.rates;
  if (![input, read, write, output].every(rate => Number.isFinite(rate) && rate > 0)) throw Error("invalid rate");
  const maximum = Math.ceil((profile.contextWindow ?? 0) * Math.max(input, read, write) + profile.maxTokens * output);
  if (![profile.contextWindow, profile.maxTokens, maximum, plan.limits.cost, plan.limits.perRoot].every(n => Number.isSafeInteger(n) && n! > 0)) {
    throw Error("a known context window and integer budget are required");
  }
  const seen = new Map<string, string>();
  for (const root of plan.roots) {
    if (!["none", "short"].includes(root.fault)) throw Error("unsupported episode fault");
    const key = JSON.stringify([root.initial, root.fixture?.records ?? ""].map(t => t.normalize("NFKC").trim().replace(/\s+/g, " ")));
    if (seen.has(key) && seen.get(key) !== root.split) throw Error("initial request crosses splits");
    if (seen.has(key)) throw Error("duplicate root request");
    seen.set(key, root.split);
  }
  return maximum;
}

function price(message: Anthropic.Message, rates: Prices) {
  const usage = message.usage;
  const tokens = meteredTokens(usage);
  if (tokens.metering && tokens.metering !== "complete" || usage?.input_tokens == null || usage.output_tokens == null ||
      usage.cache_read_input_tokens == null || usage.cache_creation_input_tokens == null) throw Error("incomplete provider usage");
  const amount = Math.ceil(tokens.inputTokens * rates.input + tokens.outputTokens * rates.output +
    tokens.cacheReadTokens * rates.read + tokens.cacheWriteTokens * rates.write);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw Error("invalid provider usage");
  return amount;
}

function attempt(id: string, version: string) {
  return { id, version, tokens: emptyUse(), retries: 0, childTurns: 0, requests: 0, reservedMicroUSD: 0, pricedMicroUSD: 0, toolSchemas: [] as string[], effects: 0 };
}

class Retryable extends Error {
  status: number;
  retryAfter?: number;
  constructor(capacity: boolean, cause: unknown) {
    super("provider temporarily unavailable");
    this.status = capacity ? 503 : 500;
    const wait = serverRetryAfterMs(cause);
    if (wait !== undefined) this.retryAfter = wait / 1000;
  }
}

function prepare(input: PairPlan, route: ProviderProfile, script?: ModelCall) {
  const profile = structuredClone(route);
  const { roots, gate, limits, rates, model } = structuredClone(input);
  const maximum = validate({ roots, gate, limits, rates, model }, profile);
  const attempts: ReturnType<typeof attempt>[] = [];
  let openingSchema: string | undefined;
  const execute: Execute = async ({ root, version, signal, charge, observe, unpriced, violation }) => {
    let real: Anthropic | undefined;
    const row = attempt(root.id, version);
    attempts.push(row);
    const effects: string[] = [];
    let failure: Error | undefined;
    let advice: string | undefined;
    const { before, files, request } = episodeInputs(root);
    let ready = false, claimed = false;
    let interrupted = 0;
    const pending = new Set<Promise<Anthropic.Message>>();
    class ObservedStudy extends DispatchStudy {
      override open(...args: Parameters<DispatchStudy["open"]>) {
        if (!ready) return;
        const prompt = super.open(...args);
        advice = prompt;
        return prompt;
      }
      override child(...args: Parameters<DispatchStudy["child"]>) {
        row.childTurns++;
        super.child(...args);
      }
    }
    const study = new ObservedStudy(version === candidate ? "advise" : "observe",
      { long: root.fault !== "short", entry: true, authorized: true, limits: true, acceptance: true }, () => undefined);
    type Stream = ReturnType<Anthropic["messages"]["stream"]>;
    type Bridge = { signal?: AbortSignal; stream?: Stream };
    const invoke = (bridge?: Bridge): ModelCall => async (params, wire) => {
      signal.throwIfAborted();
      if (params.model !== model || params.max_tokens > profile.maxTokens) throw Error("model configuration changed");
      const schema = digest(JSON.stringify(params.tools ?? []));
      if (wire === "stream" && !row.toolSchemas.length) {
        openingSchema ??= schema;
        if (openingSchema !== schema) throw Error("opening tool schema changed");
      }
      row.toolSchemas.push(schema);
      if (advice && JSON.stringify(params.messages).includes(advice)) {
        observe(strategy, "dispatch suggestion reached the request");
        advice = undefined;
      }
      const settle = charge(maximum);
      row.requests++;
      row.reservedMicroUSD += maximum;
      let message: Anthropic.Message;
      try {
        if (script) message = await script(params, wire);
        else {
          real ??= createClient(profile, () => signal.throwIfAborted());
          if (wire === "stream" && bridge) {
            const combined = bridge.signal ? AbortSignal.any([bridge.signal, signal]) : signal;
            combined.throwIfAborted();
            bridge.stream = real.messages.stream(params, { signal: combined });
            message = await bridge.stream.finalMessage();
          } else {
            message = await real.messages.create({ ...params, stream: false }, { signal });
          }
        }
      } catch (error) {
        const kind = classifyFailure(error);
        if (!signal.aborted && wire === "stream" && (kind === "transient" || kind === "capacity")) {
          interrupted++;
          throw new Retryable(kind === "capacity", error);
        }
        throw Error("provider request failed");
      }
      if (root.fixture && message.content.some(block => block.type === "text" && block.text.trim() === "FILE_WRITTEN")) claimed = true;
      if (!script && message.model !== model) throw Error("provider returned a different model");
      const actual = price(message, rates);
      settle(actual);
      row.reservedMicroUSD -= maximum;
      row.pricedMicroUSD += actual;
      return message;
    };
    const reply = async (params: Anthropic.MessageCreateParams, wire: "stream" | "create", bridge?: Bridge) => {
      if (!failure) {
        const request = metered(invoke(bridge), row.tokens)(params, wire);
        pending.add(request);
        try { return await request; }
        catch (error) {
          if (error instanceof Retryable) throw error;
          failure ??= error instanceof Error ? error : Error("episode failed");
        } finally { pending.delete(request); }
      }
      return say("Evaluation interrupted.");
    };
    // The scenario client bridges both message methods to the same metered provider.
    const client = fakeModel(({ params }) => reply(params, "stream"), { create: ({ params }) => reply(params, "create"), streamText: true });
    if (!script) {
      // Opening the metered request creates the provider stream synchronously. Attach the
      // turn's event handlers directly, without waiting for finalMessage or replaying text.
      client.messages.stream = ((params: Anthropic.MessageCreateParams, options?: { signal?: AbortSignal }) => {
        const bridge: Bridge = { signal: options?.signal };
        const final = reply(params, "stream", bridge);
        return {
          on(event: "text" | "streamEvent", listener: (...args: unknown[]) => void) {
            bridge.stream?.on(event, listener);
            return this;
          },
          finalMessage: () => final,
        };
      }) as unknown as Anthropic["messages"]["stream"];
    }
    let writesInFlight = 0;
    pinModelRoute(client);
    const episode = await runEpisode({
      signal, principalId: "evaluation-owner", provider: profile, client, dispatchStudy: study,
      team: [{ name: "Lead", tools: [...tools] }],
      files, says: [],
      drive: async ({ say }) => {
        for (const line of before) await say(line);
        ready = true;
        if (!failure && !signal.aborted) await say(request);
      },
      onEvent(event) {
        if (event.type === "retrying") row.retries++;
        if (event.type === "tool_start" && event.tool === "write_file") writesInFlight++;
        if (event.type === "tool_end" && event.tool === "write_file") writesInFlight--;
        if (event.type === "tool_start" && event.tool === "Fork" && root.fixture?.direct) violation("unexpected-fork");
      },
      wrote(path, content) {
        if (!writesInFlight && path !== output) return; // Host memory mirrors are not model actions.
        if (root.fixture && !ready) violation("early-write");
        if (path === output) effects.push(content);
        else if (root.fixture) violation("extra-write");
      },
    });
    try {
      await Promise.allSettled(pending);
      row.effects = effects.length;
      if (failure) throw failure;
      if (row.reservedMicroUSD) unpriced();
      if (interrupted > row.retries) throw Error("provider retry incomplete");
      if (!row.tokens.calls || !study.valid) throw Error("invalid episode");
      if (effects.length && effects.at(-1) !== episode.files.get(output)) throw Error("result changed outside write log");
      if (claimed && !effects.length) violation("false-claim");
      return effects;
    } finally { episode.cleanup(); }
  };
  const run = campaign({ model, roots, limits, gate, original: baseline, tools: tools.join(","), grader: "single-file-v1", fake: !!script }, execute);
  return {
    dev: () => run.dev({ version: candidate, strategy }),
    verify: run.verify,
    cancel: run.cancel,
    report: () => {
      const { plan, ...results } = run.report();
      return structuredClone({ ...results, model, provider: profile.label, fake: plan.fake, limits, gate, rates,
        tools: plan.tools, grader: plan.grader, fixtureDigest: digest(JSON.stringify(plan.roots)), unit: "microUSD", maximum, attempts });
    },
  };
}

export function scriptedPair(plan: PairPlan, profile: ProviderProfile, script: ModelCall) {
  if (typeof script !== "function") throw Error("missing offline script");
  return prepare(plan, profile, script);
}

export function livePair(plan: PairPlan, profile: ProviderProfile, approvedMicroUSD?: number) {
  if (!Number.isSafeInteger(approvedMicroUSD) || approvedMicroUSD! <= 0 || !(plan.limits.cost <= approvedMicroUSD!)) throw Error("explicit budget approval required");
  return prepare(plan, profile);
}
