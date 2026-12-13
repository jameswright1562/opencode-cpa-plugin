import { createUniqueId } from "solid-js"

export function PreferenceSelect(props: {
  label: string
  description: string
  value: string
  disabled: boolean
  options: readonly (readonly [string, string])[]
  onChange(value: string): Promise<boolean>
}) {
  const id = createUniqueId()
  return (
    <div class="cpa-setting-row">
      <div>
        <label for={id}>{props.label}</label>
        <p class="cpa-muted" id={`${id}-help`}>
          {props.description}
        </p>
      </div>
      <select
        id={id}
        aria-describedby={`${id}-help`}
        value={props.value}
        disabled={props.disabled}
        onChange={async (event) => {
          const select = event.currentTarget
          await props.onChange(select.value)
          select.value = props.value
        }}
      >
        {props.options.map(([value, label]) => (
          <option value={value}>{label}</option>
        ))}
      </select>
    </div>
  )
}

export function PreferenceToggle(props: {
  label: string
  description: string
  checked: boolean
  disabled: boolean
  onChange(value: boolean): Promise<boolean>
}) {
  const id = createUniqueId()
  return (
    <div class="cpa-setting-row">
      <div>
        <label for={id}>{props.label}</label>
        <p class="cpa-muted" id={`${id}-help`}>
          {props.description}
        </p>
      </div>
      <input
        id={id}
        type="checkbox"
        aria-describedby={`${id}-help`}
        checked={props.checked}
        disabled={props.disabled}
        onChange={async (event) => {
          const checkbox = event.currentTarget
          await props.onChange(checkbox.checked)
          checkbox.checked = props.checked
        }}
      />
    </div>
  )
}
