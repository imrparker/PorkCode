import { expect, test } from "bun:test"
import { selectTheme, selectThemeMode, supportsThemeMode, themeModes } from "@opencode/theme/tui"
import { getPorkCodeTheme } from "../../../src/theme"

test("selects complete light and dark themes independently", () => {
  const light = selectTheme(getPorkCodeTheme(), "light")
  const dark = selectTheme(getPorkCodeTheme(), "dark")
  expect(selectTheme(getPorkCodeTheme())).toEqual(light)
  expect(light.hue).toEqual(getPorkCodeTheme().light.hue)
  expect(dark.text).toEqual(getPorkCodeTheme().base.text)
  expect(dark.hue).toEqual(getPorkCodeTheme().dark.hue)
  expect(selectThemeMode(getPorkCodeTheme(), "dark")).toEqual({ theme: dark, mode: "dark" })
})

test("selects the available mode when the requested mode is missing", () => {
  const lightOnly = { base: getPorkCodeTheme().base, light: getPorkCodeTheme().light } as const
  const darkOnly = { base: getPorkCodeTheme().base, dark: getPorkCodeTheme().dark } as const

  expect(themeModes(lightOnly)).toEqual(["light"])
  expect(themeModes(darkOnly)).toEqual(["dark"])
  expect(supportsThemeMode(lightOnly, "light")).toBeTrue()
  expect(supportsThemeMode(lightOnly, "dark")).toBeFalse()
  expect(selectThemeMode(lightOnly, "dark")).toEqual({ theme: selectTheme(getPorkCodeTheme(), "light"), mode: "light" })
  expect(selectThemeMode(darkOnly, "light")).toEqual({ theme: selectTheme(getPorkCodeTheme(), "dark"), mode: "dark" })
})
