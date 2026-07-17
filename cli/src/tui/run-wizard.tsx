// 独立的向导 ink App：在 env 注入前运行，因此本文件（及其依赖）
// 不得 import 任何 ../src 核心模块。
import { render } from 'ink'
import type { CliConfig } from '../config'
import { SetupWizard } from './SetupWizard'

export async function runSetupWizardTui(existing?: CliConfig | null): Promise<CliConfig | null> {
  let result: CliConfig | null = null

  const instance = render(
    <SetupWizard
      existing={existing}
      onDone={config => {
        result = config
        instance.unmount()
      }}
      onCancel={() => instance.unmount()}
    />,
  )
  await instance.waitUntilExit()
  return result
}
