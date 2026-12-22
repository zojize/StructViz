import type { Page } from '@playwright/test'

/** Record the link in this tab without touching the system clipboard. */
export async function captureClipboard(page: Page) {
  await page.addInitScript(() => {
    const record = (text: string) => sessionStorage.setItem('copied', text)
    Object.defineProperties(navigator.clipboard, {
      write: { value: async ([item]: ClipboardItem[]) => record(await (await item.getType('text/plain')).text()) },
      writeText: { value: async (text: string) => record(text) },
    })
    const exec = document.execCommand.bind(document)
    document.execCommand = (command, ...args) => {
      if (command !== 'copy')
        return exec(command, ...args)
      record((document.activeElement as HTMLTextAreaElement).value)
      return true
    }
  })
}
