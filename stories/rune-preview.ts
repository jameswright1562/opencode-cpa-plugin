import type { DesktopUi } from "../src/desktop/views"

// Render the CPA views in a browser with the same labels and actions as the Rune controls.
type Node = UiNode | string | number | false | null | undefined
const elements = new WeakMap<UiNode, HTMLElement>()
function wrap(domElement: HTMLElement): UiNode {
  const node: UiNode = { __opencodeBrand: "UiNode" }
  elements.set(node, domElement)
  return node
}
function element(node: UiNode): HTMLElement {
  const result = elements.get(node)
  if (!result) throw new Error("Unknown preview node")
  return result
}
type Props = UiBoxProps & UiTextProps
type ControlProps = { label?: string; disabled?: boolean; placeholder?: string }
const palette: Record<string, string> = {
  "border-weak": "#d0d5dd",
  "surface-2": "#e9edf2",
  "status-danger": "#a4262c",
  "status-warning": "#945300",
  "status-success": "#176a43",
  "text-base": "#152233",
  "text-weak": "#475569",
}
const dimension = (value?: UiSize) =>
  value === "full" ? "100%" : typeof value === "number" ? `${value}px` : (value ?? "")

function layout(tag: string, props: Props = {}, children: Node[] = [], direction?: "row" | "column") {
  const el = document.createElement(tag)
  if (props.role) el.setAttribute("role", props.role)
  if (props.label) el.setAttribute("aria-label", props.label)
  Object.assign(el.style, {
    display: direction ? "flex" : "",
    flexDirection: direction,
    flexWrap: props.wrap && direction === "row" ? "wrap" : "",
    flexGrow: props.grow,
    minWidth: "0",
    width: dimension(props.w),
    height: dimension(props.h),
    gap: dimension(props.gap),
    padding: dimension(props.pad),
    paddingBottom: dimension(props.pb),
    borderRadius: dimension(props.radius),
    border: props.border ? `1px solid ${palette[props.border]}` : "",
    overflowY: props.scrollY ? "auto" : props.clip ? "hidden" : "",
    backgroundColor: props.fill ? palette[props.fill] : "",
  })
  el.append(
    ...children.flatMap((child) =>
      child === false || child == null ? [] : [typeof child === "object" ? element(child) : String(child)],
    ),
  )
  return el
}

function configure(el: HTMLInputElement | HTMLButtonElement | HTMLSelectElement, props: ControlProps) {
  if (props.label) el.setAttribute("aria-label", props.label)
  el.disabled = Boolean(props.disabled)
}

const preview: DesktopUi = {
  box: (props: UiBoxProps, children: Node[] = []) => wrap(layout("div", props, children)),
  row: (props: UiBoxProps, children: Node[] = []) => wrap(layout("div", props, children, "row")),
  col: (props: UiBoxProps, children: Node[] = []) => wrap(layout("div", props, children, "column")),
  spacer: () => wrap(layout("span", { grow: 1 })),
  text(content: string | number, props: UiTextProps = {}) {
    const el = layout(props?.role === "heading" ? "h3" : "span", props, [content])
    Object.assign(el.style, {
      color: palette[props?.color ?? "text-base"],
      fontFamily: props?.mono ? "monospace" : "",
      fontSize: dimension(props?.size),
      fontWeight: props?.weight === "semibold" ? "600" : "",
      margin: "0",
    })
    return wrap(el)
  },
  button(props: UiButtonProps) {
    const el = document.createElement("button")
    el.type = "button"
    el.textContent = props.text ?? ""
    configure(el, props)
    el.addEventListener("click", () => {
      props.onPress?.({ kind: "press" })
    })
    return wrap(el)
  },
  field(props: UiFieldProps) {
    const el = document.createElement("input")
    el.value = props.editor.Text()
    el.placeholder = props.placeholder ?? ""
    configure(el, props)
    el.addEventListener("input", () => props.editor.SetText(el.value))
    return wrap(el)
  },
  select(props: UiSelectProps) {
    const el = document.createElement("select")
    configure(el, props)
    for (const option of props.options) el.add(new Option(option.label, option.value))
    el.value = props.value ?? ""
    el.addEventListener("change", () => {
      props.onChange?.({ kind: "change", value: el.value })
    })
    return wrap(el)
  },
  switch(props: UiSwitchProps) {
    const el = document.createElement("input")
    el.type = "checkbox"
    el.checked = props.checked
    el.setAttribute("role", "switch")
    configure(el, props)
    el.addEventListener("change", () => {
      props.onChange?.({ kind: "change", checked: el.checked })
    })
    return wrap(el)
  },
  checkbox(props: UiCheckboxProps) {
    const label = document.createElement("label")
    const el = element(preview.switch(props))
    el.removeAttribute("role")
    label.append(el, " ", props.text)
    return wrap(label)
  },
  settingsRow(props: UiSettingsRowProps, control?: UiNode) {
    return wrap(layout("div", { gap: 8 }, [props.title, preview.spacer(), control], "row"))
  },
}

export const runePreview = preview
export const view = { Handler: (handler: UiHandler) => handler }

export function editor(initial = ""): Editor {
  let text = initial
  return {
    Text: () => text,
    SetText: (next: string) => {
      text = next
    },
  } as Editor
}

export function storySurface(node: UiNode) {
  const surface = document.createElement("main")
  surface.style.cssText =
    "box-sizing:border-box;width:100%;max-width:640px;height:560px;overflow:auto;padding:16px;background:white;color:#152233;font:14px system-ui"
  surface.append(element(node))
  return surface
}
