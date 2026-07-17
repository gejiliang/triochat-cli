import { render } from 'ink'
import type { ChatMode } from '@/lib/modes/types'
import type { CliConfig } from '../config'
import { App } from './App'

export interface TuiOptions {
  config: CliConfig
  mode: ChatMode
  rounds: number
  noSave: boolean
}

export async function runTui(options: TuiOptions): Promise<void> {
  const instance = render(<App {...options} />, { exitOnCtrlC: false })
  await instance.waitUntilExit()
}
