import { TextAttributes } from "@opentui/core"
import { useTheme } from "../context/theme"

// Typographic wordmark: the quiet lockup the desktop app renders on its new-session
// screen, drawn as plain terminal text instead of block art.
export function Logo() {
  const theme = useTheme()
  return (
    <text fg={theme.text.muted} attributes={TextAttributes.BOLD} selectable={false}>
      porkcode
    </text>
  )
}