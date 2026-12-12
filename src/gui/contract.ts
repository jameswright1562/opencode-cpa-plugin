import { Ipc } from "@opencode/plugin/gui"
import { Schema } from "effect"

/** Main-process embed id for the optional embedded web dashboard (Phase 4b stretch). */
export const CpaEmbed = Ipc.define({
  id: "cpa.embed",
  methods: {
    embedID: { output: Schema.String },
  },
})
