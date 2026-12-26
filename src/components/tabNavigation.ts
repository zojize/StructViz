/** Activate the focused tab as the user moves through a horizontal tablist. */
export function navigateTabs(event: KeyboardEvent) {
  if (event.altKey || event.ctrlKey || event.metaKey)
    return
  const list = event.currentTarget as HTMLElement
  const tabs = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
  const index = tabs.indexOf(event.target as HTMLButtonElement)
  if (index < 0)
    return

  let next: number
  if (event.key === 'ArrowLeft')
    next = (index + tabs.length - 1) % tabs.length
  else if (event.key === 'ArrowRight')
    next = (index + 1) % tabs.length
  else if (event.key === 'Home')
    next = 0
  else if (event.key === 'End')
    next = tabs.length - 1
  else
    return

  event.preventDefault()
  tabs[next].focus()
  tabs[next].click()
}
