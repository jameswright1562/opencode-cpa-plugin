import { Rpc } from "@opencode/plugin/rpc"
import { Schema } from "effect"
import { PreferencesSchema, PreferencePatchSchema, QuotaDisplaySchema, RangeSchema } from "./preferences"

const text = Schema.String
const number = Schema.Finite
const optionalText = Schema.optional(text)
const optionalNumber = Schema.optional(number)
const optionalBoolean = Schema.optional(Schema.Boolean)

const strict = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Schema.toStandardSchemaV1(schema, { parseOptions: { onExcessProperty: "error" } })

const list = <S extends Schema.Top>(schema: S) => Schema.mutable(Schema.Array(schema))
const Empty = strict(Schema.Struct({}))
const AccountID = Schema.Struct({ accountID: text })
const AccountFilter = Schema.Struct({ accountID: optionalText })
const Preferences = strict(PreferencesSchema)
const NotFound = { not_found: strict(AccountID) }

const QuotaWindow = Schema.Struct({ name: text, usedPercent: optionalNumber, resetsAt: optionalNumber })
const ResetCredit = Schema.Struct({ title: optionalText, expiresAt: optionalNumber, noExpiry: optionalBoolean })
const quotaFields = {
  ts: number,
  planType: optionalText,
  availableResets: optionalNumber,
  resetCredits: Schema.optional(list(ResetCredit)),
  windows: list(QuotaWindow),
}
const Quota = Schema.Struct(quotaFields)
const Snapshots = strict(Schema.Struct({ snapshots: list(Schema.Struct({ key: text, ...quotaFields })) }))
/** A model that takes more than text and images, such as audio or video. */
const MediaModel = Schema.Struct({ model: text, inputs: list(text) })
const Account = Schema.Struct({
  id: text,
  slug: text,
  email: text,
  planType: text,
  disabled: optionalText,
  models: list(text),
  providerModels: Schema.optional(list(text)),
  expiresAt: optionalNumber,
  contextLimit: optionalNumber,
  mediaModels: Schema.optional(list(MediaModel)),
})

const Provider = Schema.Struct({ accountID: text, name: text, enabled: Schema.Boolean, models: list(text) })
const ProviderUpdate = Schema.Struct({
  accountID: text,
  name: Schema.optional(text.check(Schema.isMaxLength(80))),
  enabled: optionalBoolean,
  models: Schema.optional(list(text).check(Schema.isMaxLength(200))),
})
const HealthCheck = Schema.Struct({
  accountID: text,
  checkedAt: number,
  expiresAt: number,
  credentials: Schema.Literals(["valid", "error"]),
  quota: Schema.Literals(["updated", "error", "unavailable"]),
  snapshot: Schema.optional(Quota),
  message: optionalText,
})
const LogLine = Schema.Struct({ timestamp: number, level: Schema.Literals(["info", "error"]), message: text })

const rollupFields = {
  requests: number,
  failed: number,
  inputTokens: number,
  outputTokens: number,
  reasoningTokens: number,
  cachedTokens: number,
  totalTokens: number,
  latencyMsSum: number,
  ttftMsSum: number,
  ttftCount: number,
  costUsd: number,
  costKnown: number,
}
const UsageEvent = Schema.Struct({
  ts: number,
  accountID: text,
  email: optionalText,
  model: text,
  responseModel: optionalText,
  reasoningEffort: optionalText,
  inputTokens: optionalNumber,
  outputTokens: optionalNumber,
  reasoningTokens: optionalNumber,
  cachedTokens: optionalNumber,
  totalTokens: optionalNumber,
  latencyMs: optionalNumber,
  ttftMs: optionalNumber,
  statusCode: optionalNumber,
  failed: Schema.Boolean,
  stream: Schema.Boolean,
  sessionID: optionalText,
  costUsd: optionalNumber,
  costAvailable: optionalBoolean,
})

const requestFilters = { accountID: optionalText, model: optionalText, limit: optionalNumber }
const priceFields = { inputPer1M: number, outputPer1M: number, cacheReadPer1M: number }
const Flag = Schema.Literal(true)

export const Cpa = Rpc.define({
  id: "cpa",
  methods: {
    restartServer: { input: Empty, output: strict(Schema.Struct({ restarted: Flag })) },
    overview: {
      input: strict(Schema.Struct({ from: optionalText, to: optionalText, range: Schema.optional(RangeSchema) })),
      output: strict(
        Schema.Struct({
          total: Schema.Struct(rollupFields),
          byModel: list(Schema.Struct({ model: text, ...rollupFields })),
          byDay: list(Schema.Struct({ day: text, ...rollupFields })),
        }),
      ),
    },
    accounts: { input: Empty, output: strict(Schema.Struct({ accounts: list(Account) })) },
    quota: { input: strict(AccountFilter), output: Snapshots, errors: NotFound },
    quotaHistory: { input: strict(Schema.Struct(requestFilters)), output: Snapshots },
    requestEvents: {
      input: strict(Schema.Struct({ ...requestFilters, failed: optionalBoolean })),
      output: strict(Schema.Struct({ events: list(UsageEvent), scanned: number })),
    },
    logs: { input: Empty, output: strict(Schema.Struct({ lines: list(LogLine) })) },
    refreshAccount: {
      input: strict(AccountID),
      output: strict(Schema.Struct({ accountID: text, email: text, models: list(text) })),
      errors: NotFound,
    },
    setPrice: {
      input: strict(
        Schema.Struct({
          model: text,
          inputPer1M: optionalNumber,
          outputPer1M: optionalNumber,
          cacheReadPer1M: optionalNumber,
        }),
      ),
      output: strict(Schema.Struct({ model: text, ...priceFields })),
    },
    getPreferences: { input: Empty, output: Preferences },
    updatePreferences: { input: strict(PreferencePatchSchema), output: Preferences },
    setQuotaDisplay: { input: strict(Schema.Struct({ quotaDisplay: QuotaDisplaySchema })), output: Preferences },
    getManagement: { input: Empty, output: strict(Schema.Struct({ providers: list(Provider) })) },
    updateProvider: { input: strict(ProviderUpdate), output: strict(Provider) },
    importAccount: {
      input: strict(Schema.Struct({ filePath: text })),
      output: strict(Schema.Struct({ imported: Flag })),
    },
    signInChatGpt: { input: Empty, output: strict(Schema.Struct({ signedIn: Flag, created: Schema.Boolean })) },
    removeAccount: { input: strict(AccountID), output: strict(Schema.Struct({ removed: Flag })) },
    checkAccount: {
      input: strict(Schema.Struct({ accountID: text, forceRefresh: optionalBoolean })),
      output: strict(HealthCheck),
    },
  },
  events: {
    "usage.updated": { schema: strict(Schema.Struct({ accountID: optionalText, model: optionalText })) },
    "account.updated": { schema: strict(Schema.Struct({ accountID: optionalText, state: optionalText })) },
    "preferences.updated": { schema: Empty },
    "log.added": { schema: strict(LogLine) },
  },
})

type Methods = typeof Cpa.methods
export type CpaRpcMethod = keyof Methods
export type CpaRpcInput<M extends CpaRpcMethod> = Rpc.Input<Methods[M]["input"]>
export type CpaRpcOutput<M extends CpaRpcMethod> = Rpc.Output<Methods[M]["output"]>
export type CpaRpcEvent = Rpc.EventInput<typeof Cpa>
