/**
 * The one writer of `document.title`: the app sets the normal title of the current language, and a room may
 * put a notice over it (a hidden tab). Whichever changes, the title shown is the notice if there is one.
 */
let normal: string | null = null
let notice: string | null = null
/** Who owns the notice: a newer owner supersedes an older one, whose clearing then does nothing. */
let owner = 0

const write = () => {
  if (notice ?? normal) document.title = (notice ?? normal)!
}

export function setNormalTitle(title: string) {
  normal = title
  write()
}

/** `fallback` is the normal title if the app has not set one (a room rendered on its own). */
export function setTitleNotice(title: string, fallback: string): number {
  normal ??= fallback
  notice = title
  owner += 1
  write()
  return owner
}

/** Drops the notice of `token`. The DOM is only rewritten if the title is still that notice. */
export function clearTitleNotice(token: number) {
  if (token !== owner || notice === null) return
  const stillOurs = document.title === notice
  notice = null
  if (stillOurs) write()
}
