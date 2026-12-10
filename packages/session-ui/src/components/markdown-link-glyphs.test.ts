import { GlobalRegistrator } from "@happy-dom/global-registrator"
import { afterAll, beforeAll, expect, test } from "bun:test"
import { markExternalLinkFavicons } from "./markdown-link-glyphs"

beforeAll(() => GlobalRegistrator.register())

afterAll(() => GlobalRegistrator.unregister())

test("marks http links with a local glyph span and never a remote favicon image", () => {
  const root = document.createElement("div")
  root.innerHTML =
    '<p><a class="external-link" href="https://example.com/page">Example</a> ' +
    '<a class="external-link" href="https://GITHUB.com/org/repo">Repo</a> ' +
    '<a class="external-link" href="mailto:team@example.com">Mail</a></p>'
  markExternalLinkFavicons(root)

  const [example, github, mail] = Array.from(root.querySelectorAll("a.external-link"))
  expect(example?.firstElementChild?.className).toBe("markdown-link-favicon")
  expect(example?.firstElementChild?.getAttribute("aria-hidden")).toBe("true")
  expect(example?.firstElementChild?.hasAttribute("data-github")).toBe(false)
  expect(github?.firstElementChild?.hasAttribute("data-github")).toBe(true)
  expect(mail?.querySelector(".markdown-link-favicon")).toBeNull()
  expect(root.querySelector("img")).toBeNull()
  expect(root.querySelector("[src]")).toBeNull()
  expect(root.innerHTML).not.toContain("google.com")
})

test("leaves links that already carry an image or empty text alone", () => {
  const root = document.createElement("div")
  root.innerHTML =
    '<p><a class="external-link" href="https://example.com/one"><img src="/local.png">One</a> ' +
    '<a class="external-link" href="https://example.com/two">   </a></p>'
  markExternalLinkFavicons(root)

  expect(root.querySelector(".markdown-link-favicon")).toBeNull()
})
