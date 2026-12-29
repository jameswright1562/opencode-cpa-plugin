import { expect, test } from "bun:test"
import { Provider } from "@opencode/plugin"
import { toModelInfo } from "../src/index"

const providerID = Provider.ID.make("cpa-test")
const model = (id: string) => toModelInfo(providerID, { id, efforts: [] })

test("gpt-6.3-astra accepts video and audio input", () => {
  expect(model("gpt-6.3-astra").capabilities.input).toEqual(["text", "image", "video", "audio"])
})

test("other models keep text and image input", () => {
  for (const id of ["gpt-6.2-astra", "gpt-6-astra", "gpt-6.1-sol"]) {
    expect(model(id).capabilities.input).toEqual(["text", "image"])
  }
})
