import { Rpc } from "@opencode/plugin/rpc"

const Range = {
  type: "object",
  additionalProperties: false,
  properties: {
    from: { type: "string" },
    to: { type: "string" },
    range: { type: "string", enum: ["today", "7d", "30d"] },
  },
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
    logs: { input: Empty, output: Out },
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
    getPreferences: {
      input: Empty,
      output: Out,
    },
    getManagement: { input: Empty, output: Out },
    updateProvider: {
      input: {
        type: "object",
        required: ["accountID"],
        additionalProperties: false,
        properties: {
          accountID: { type: "string" },
          name: { type: "string", maxLength: 80 },
          enabled: { type: "boolean" },
          models: { type: "array", maxItems: 200, items: { type: "string" } },
        },
      },
      output: Out,
    },
    importAccount: {
      input: {
        type: "object",
        required: ["filePath"],
        additionalProperties: false,
        properties: { filePath: { type: "string" } },
      },
      output: Out,
    },
    signInChatGpt: {
      input: Empty,
      output: Out,
    },
    removeAccount: {
      input: {
        type: "object",
        required: ["accountID"],
        additionalProperties: false,
        properties: { accountID: { type: "string" } },
      },
      output: Out,
    },
    checkAccount: {
      input: {
        type: "object",
        required: ["accountID"],
        additionalProperties: false,
        properties: { accountID: { type: "string" }, forceRefresh: { type: "boolean" } },
      },
      output: Out,
    },
    updatePreferences: {
      input: {
        type: "object",
        additionalProperties: false,
        properties: {
          range: { type: "string", enum: ["today", "7d", "30d"] },
          quotaDisplay: { type: "string", enum: ["used", "remaining"] },
          compact: { type: "boolean" },
          hideEmails: { type: "boolean" },
          showDisabledAccounts: { type: "boolean" },
          accountSort: { type: "string", enum: ["original", "name", "quota"] },
          modelList: { type: "string", enum: ["expanded", "collapsed", "hidden"] },
          refreshIntervalSeconds: { type: "number", enum: [0, 30, 60, 300] },
          warningPercent: { type: "number" },
          criticalPercent: { type: "number" },
          accounts: {
            type: "object",
            additionalProperties: {
              type: "object",
              additionalProperties: false,
              properties: {
                displayName: { type: "string", maxLength: 80 },
                hiddenFromDashboard: { type: "boolean" },
              },
            },
          },
        },
      },
      output: Out,
    },

    setQuotaDisplay: {
      input: {
        type: "object",
        additionalProperties: false,
        required: ["quotaDisplay"],
        properties: {
          quotaDisplay: {
            type: "string",
            enum: ["used", "remaining"],
          },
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
    "preferences.updated": {
      schema: Empty,
    },
    "log.added": {
      schema: {
        type: "object",
        additionalProperties: false,
        properties: {
          timestamp: { type: "number" },
          level: { type: "string", enum: ["info", "error"] },
          message: { type: "string" },
        },
        required: ["timestamp", "level", "message"],
      },
    },
  },
})
