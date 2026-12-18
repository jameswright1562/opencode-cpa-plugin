import { expect, test } from "bun:test"
import type { Plugin } from "@opencode/plugin/tui"
import { openTuiManagement } from "../src/tuiManagement"
import type { ManagementSource } from "../src/managementData"

const accounts = async () => [
  { id: "one", slug: "personal", email: "private@example.com", planType: "plus", models: ["gpt-test"] },
]

function fixture(choices: unknown[], prompts: (string | undefined)[] = [], confirmed = false) {
  const calls: unknown[] = []
  const messages: string[] = []
  const source: ManagementSource = {
    getManagement: async () => ({ providers: [{ accountID: "one", name: "", enabled: true, models: [] }] }),
    updateProvider: async (input) => {
      calls.push(input)
    },
    importAccount: async (input) => {
      calls.push(input)
    },
    signInChatGpt: async () => {
      calls.push({ signIn: true })
    },
    removeAccount: async (input) => {
      calls.push(input)
    },
    checkAccount: async (input) => {
      calls.push(input)
      return {
        accountID: "one",
        checkedAt: 1,
        expiresAt: 2,
        credentials: "valid",
        quota: "updated",
        snapshot: { ts: 1, windows: [{ name: "primary", usedPercent: 25, resetsAt: 2_000_000 }] },
      }
    },
  }
  const context = {
    ui: {
      dialog: {
        select: async () => choices.shift(),
        prompt: async () => prompts.shift(),
        confirm: async () => confirmed,
        alert: async ({ message }: { message: string }) => {
          messages.push(message)
        },
      },
      toast: {
        show: ({ message }: { message: string }) => {
          messages.push(message)
        },
      },
    },
  } as unknown as Pick<Plugin.Context, "ui">
  return { source, context, accounts, calls, messages }
}

test("terminal removal requires explicit confirmation and cancelled prompts never mutate", async () => {
  /* oxlint-disable no-await-in-loop -- Exercise each dialog sequence before checking its recorded actions. */
  for (const selections of [[undefined], ["remove", undefined], ["remove", "one"], ["import"]]) {
    const state = fixture(selections)
    await openTuiManagement(state.context, state.source, state.accounts)
    expect(state.calls).toEqual([])
  }
  /* oxlint-enable no-await-in-loop */
  const state = fixture(["remove", "one"], [], true)
  await openTuiManagement(state.context, state.source, state.accounts)
  expect(state.calls).toEqual([{ accountID: "one" }])
})

test("terminal provider settings save model restrictions and reject unavailable IDs", async () => {
  const state = fixture(["provider", "one", "models"], ["gpt-test, gpt-test"])
  await openTuiManagement(state.context, state.source, state.accounts)
  expect(state.calls).toEqual([{ accountID: "one", models: ["gpt-test"] }])
  const invalid = fixture(["provider", "one", "models"], ["not-discovered"])
  await openTuiManagement(invalid.context, invalid.source, invalid.accounts)
  expect(invalid.calls).toEqual([])
  expect(invalid.messages[0]).toContain("gpt-test")
})

test("terminal health check shows quota and reset data and force rotation is separate", async () => {
  /* oxlint-disable no-await-in-loop -- Exercise each dialog sequence before checking its recorded actions. */
  for (const action of ["check", "tokens"]) {
    const state = fixture([action, "one"])
    await openTuiManagement(state.context, state.source, state.accounts)
    expect(state.calls).toEqual([{ accountID: "one", forceRefresh: action === "tokens" }])
    expect(state.messages[0]).toContain("25% used")
    expect(state.messages[0]).toContain("resets")
    expect(state.messages[0]).not.toContain("private@example.com")
  }
  /* oxlint-enable no-await-in-loop */
})

test("terminal sign-in opens ChatGPT and keeps private errors off the toast", async () => {
  const state = fixture(["signin"])
  await openTuiManagement(state.context, state.source, state.accounts)
  expect(state.calls).toEqual([{ signIn: true }])
  expect(state.messages[0]).toContain("Codex account connected")
  const failed = fixture(["signin"])
  failed.source.signInChatGpt = async () => {
    throw new Error("secret-token")
  }
  await openTuiManagement(failed.context, failed.source, failed.accounts)
  expect(failed.messages[0]).toContain("Could not complete")
  expect(failed.messages.join()).not.toContain("secret-token")
})

test("terminal management does not expose private exception messages", async () => {
  const state = fixture(["import"], ["C:/auth.json"])
  state.source.importAccount = async () => {
    throw new Error("secret-token")
  }
  await openTuiManagement(state.context, state.source, state.accounts)
  expect(state.messages[0]).toContain("Could not complete")
  expect(state.messages.join()).not.toContain("secret-token")
})
