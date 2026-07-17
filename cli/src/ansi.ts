const colorEnabled = (): boolean => {
  if (process.env.NO_COLOR) return false
  if (process.env.FORCE_COLOR) return true
  return Boolean(process.stdout.isTTY)
}

let enabled = colorEnabled()

export function setColorEnabled(value: boolean): void {
  enabled = value
}

const wrap = (code: string) => (text: string): string =>
  enabled ? `\x1b[${code}m${text}\x1b[0m` : text

export const bold = wrap('1')
export const dim = wrap('2')
export const red = wrap('31')
export const green = wrap('32')
export const yellow = wrap('33')
export const blue = wrap('34')
export const magenta = wrap('35')
export const cyan = wrap('36')
export const white = wrap('37')

// SpeakerConfig.color 是 Tailwind 色名（emerald/orange/blue/amber/...）
const TAILWIND_TO_ANSI: Record<string, (text: string) => string> = {
  emerald: green,
  green,
  orange: yellow,
  amber: yellow,
  yellow,
  blue,
  sky: cyan,
  cyan,
  purple: magenta,
  violet: magenta,
  red,
  white,
}

export function speakerColor(tailwindColor: string): (text: string) => string {
  return TAILWIND_TO_ANSI[tailwindColor] || cyan
}
