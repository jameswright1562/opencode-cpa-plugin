import { Rpc } from "@opencode/plugin/rpc"

const Range = {
  type: "object",
  additionalProperties: false,
  properties: { from: { type: "string" }, to: { type: "string" } },
} as const

const Empty = { type: "object", additionalProperties: false } as const
const Out = { type: "object" } as const

export const Cpa = Rpc.define({
  id: "cpa",
  methods: {
    overview: { input: Range, output: Out },
    accounts: { input: Empty, output: Out },
    quota: {
      input: {
        type: "object",
        additionalProperties: false,
        properties: { accountID: { type: "string" } },
      },
      output: Out,
      errors: {
        not_found: {
          type: "object",
          properties: { accountID: { type: "string" } },
          required: ["accountID"],
          additionalProperties: false,
        },
      },
    },
    requestEvents: {
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          limit: { type: "number" },
          accountID: { type: "string" },
          model: { type: "string" },
          failed: { type: "boolean" },
        },
      },
      output: Out,
    },
    refreshAccount: {
      input: {
        type: "object",
        required: ["accountID"],
        additionalProperties: false,
        properties: { accountID: { type: "string" } },
      },
      output: Out,
      errors: {
        not_found: {
          type: "object",
          properties: { accountID: { type: "string" } },
          required: ["accountID"],
          additionalProperties: false,
        },
      },
    },
    quotaHistory: {
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          accountID: { type: "string" },
          model: { type: "string" },
          limit: { type: "number" },
        },
      },
      output: Out,
    },
    setPrice: {
      input: {
        type: "object",
        required: ["model"],
        additionalProperties: false,
        properties: {
          model: { type: "string" },
          inputPer1M: { type: "number" },
          outputPer1M: { type: "number" },
          cacheReadPer1M: { type: "number" },
        },
      },
      output: Out,
    },
  },
  events: {
    "usage.updated": {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { accountID: { type: "string" }, model: { type: "string" } },
      },
    },
    "account.updated": {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: { accountID: { type: "string" }, state: { type: "string" } },
      },
    },
  },
})
