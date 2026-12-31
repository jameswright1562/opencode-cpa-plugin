import { expect, test } from "bun:test"
import { Model, Provider } from "@opencode/plugin"
import { DEFAULT_CONTEXT_LIMIT, readContextLimit, toModelInfo } from "../src/modelInfo"

const providerID = Provider.ID.make("cpa-test")
const catalogProvider = Provider.ID.make("openai")

function catalogEntry(id: string, input: string[]): Model.Info {
  const base = Model.Info.default(catalogProvider, Model.ID.make(id))
  return {
    ...base,
    settings: { baseURL: "https://example.test/direct" },
    headers: { "chatgpt-account-id": "someone-else" },
    package: "@opencode/ai/providers/openai/somewhere-else",
    compatibility: { supportsEffortUpdates: true },
    capabilities: { tools: true, freeform: ["text", "lark"], input, output: ["text"] },
    limit: { context: 400_000, input: 272_000, output: 100_000 },
  } as Model.Info
}

const build = (id: string, options: { catalog?: Model.Info; route?: "codex" | "plan" } = {}) =>
  toModelInfo(providerID, {
    model: { id, efforts: ["low", "high"] },
    catalog: options.catalog,
    contextLimit: DEFAULT_CONTEXT_LIMIT,
    route: options.route ?? "codex",
  })

test("gpt-6.3-astra always accepts audio and video, on top of the catalog", () => {
  expect(build("gpt-6.3-astra").capabilities.input).toEqual(["text", "image", "audio", "video"])
  const astra = build("gpt-6.3-astra", { catalog: catalogEntry("gpt-6.3-astra", ["text", "image", "pdf", "audio"]) })
  expect(astra.capabilities.input).toEqual(["text", "image", "pdf", "audio", "video"])
})

test("other models take their inputs from the catalog, or text and image without one", () => {
  expect(build("gpt-6.2-sol").capabilities.input).toEqual(["text", "image"])
  const sol = build("gpt-6.2-sol", { catalog: catalogEntry("gpt-6.2-sol", ["text", "image", "pdf"]) })
  expect(sol.capabilities.input).toEqual(["text", "image", "pdf"])
})

test("the context limit replaces the catalog window and keeps the catalog output limit", () => {
  const model = build("gpt-6.2-sol", { catalog: catalogEntry("gpt-6.2-sol", ["text"]) })
  expect(model.limit).toEqual({ context: 600_000, input: 500_000, output: 100_000 })
  expect(build("gpt-new").limit).toEqual({ context: 628_000, input: 500_000, output: 128_000 })
})

test("codex accounts inherit freeform tools and request flags; plan accounts keep JSON tools", () => {
  const catalog = catalogEntry("gpt-6.2-sol", ["text"])
  const codex = build("gpt-6.2-sol", { catalog })
  expect(codex.capabilities.freeform).toEqual(["text", "lark"])
  expect(codex.compatibility).toEqual({ supportsEffortUpdates: true })
  const plan = build("gpt-6.2-sol", { catalog, route: "plan" })
  expect(plan.capabilities.freeform).toEqual([])
  expect(plan.compatibility).toBeUndefined()
})

test("routing fields from the catalog are never copied, so requests stay on the CPA proxy", () => {
  const model = build("gpt-6.2-sol", { catalog: catalogEntry("gpt-6.2-sol", ["text"]) })
  expect(model.providerID).toBe(providerID)
  expect(model.settings).toBeUndefined()
  expect(model.headers).toBeUndefined()
  expect(model.package).toBeUndefined()
  expect(model.cost).toEqual([])
  expect(model.variants.map((variant) => variant.settings)).toEqual([
    { reasoningEffort: "low" },
    { reasoningEffort: "high" },
  ])
})

test("contextLimit accepts only a positive whole number of tokens", () => {
  expect(readContextLimit(300_000)).toBe(300_000)
  for (const bad of [undefined, 0, -1, 1.5, "500000", Number.NaN, Number.POSITIVE_INFINITY])
    expect(readContextLimit(bad)).toBe(DEFAULT_CONTEXT_LIMIT)
})
