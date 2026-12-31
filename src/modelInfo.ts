import { Model, type Provider } from "@opencode/plugin"
import type { DiscoveredModel } from "./codex"

/** OpenCode's own catalog provider for the same model IDs. */
export const CATALOG_PROVIDER_ID = "openai"

/** Input tokens a CPA model can hold. Override with the `contextLimit` plugin option. */
export const DEFAULT_CONTEXT_LIMIT = 500_000

/** Every Codex model in the OpenCode catalog allows 128k output; used when a model is not in the catalog yet. */
const FALLBACK_OUTPUT_LIMIT = 128_000

/** Inputs added on top of the catalog. Astra must take audio and video even if the catalog lists fewer. */
const EXTRA_INPUT: Record<string, readonly string[]> = { "gpt-6.3-astra": ["audio", "video"] }

/**
 * `codex` accounts use the ChatGPT Codex backend, where freeform tools were checked live.
 * `plan` accounts (Sign in with ChatGPT) use api.openai.com and were not, so they keep JSON tools.
 */
export type ModelRoute = "codex" | "plan"

/** A positive whole number of tokens, or the default. */
export function readContextLimit(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : DEFAULT_CONTEXT_LIMIT
}

export function toModelInfo(
  providerID: Provider.ID,
  input: { model: DiscoveredModel; catalog?: Model.Info; contextLimit: number; route: ModelRoute },
): Model.Info {
  const { model, catalog, contextLimit, route } = input
  const output = catalog?.limit.output ?? FALLBACK_OUTPUT_LIMIT
  const codex = route === "codex"
  // Copy only what describes the model. Catalog entries also carry settings, headers and a package
  // that point at OpenAI directly, and copying those would send requests around the CPA proxy.
  return {
    ...Model.Info.default(providerID, Model.ID.make(model.id)),
    ...(codex && catalog?.compatibility ? { compatibility: catalog.compatibility } : {}),
    limit: { context: contextLimit + output, input: contextLimit, output },
    capabilities: {
      ...catalog?.capabilities,
      tools: true,
      freeform: codex ? (catalog?.capabilities.freeform ?? []) : [],
      input: inputTypes(model.id, catalog),
      output: ["text"],
    },
    variants: model.efforts.map((effort) => ({
      id: Model.VariantID.make(effort),
      settings: { reasoningEffort: effort },
    })),
    // ChatGPT plans are subscriptions, so CPA reports no per-token price, like OpenCode's own ChatGPT sign-in.
    cost: [],
  }
}

function inputTypes(modelID: string, catalog: Model.Info | undefined) {
  const listed = catalog?.capabilities.input ?? ["text", "image"]
  return [...new Set([...listed, ...(EXTRA_INPUT[modelID] ?? [])])]
}
