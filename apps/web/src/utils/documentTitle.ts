/**
 * The one writer of `document.title`: the app sets the normal title of the current language, and a room may
 * put a notice over it (a hidden tab). Whichever changes, the title shown is the notice if there is one.
 */
let normal: string | null = null
let notice: string | null = null

const write = () => {
  if (notice ?? normal) document.title = (notice ?? normal)!
}

export function setNormalTitle(title: string) {
  normal = title
  write()
}

/** `fallback` is the normal title if the app has not set one (a room rendered on its own). */
export function setTitleNotice(title: string | null, fallback: string) {
  normal ??= fallback
  notice = title
  write()
}
