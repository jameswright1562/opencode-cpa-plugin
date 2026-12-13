import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

/** Contract reserved for an optional embedded dashboard; the current GUI uses native plugin panels. */
export const CpaEmbed = Ipc.define({
  id: "cpa.embed",
  methods: {
    embedID: { output: Schema.String },
  },
})
