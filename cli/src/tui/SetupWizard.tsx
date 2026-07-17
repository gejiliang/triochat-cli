// ink 配置向导 v2：provider 管理（可多个端点）→ 跨 provider 模型选择 →
// maxTokens → 语言 → 摘要确认。不 import 任何核心模块（env 注入前运行）。
import { useEffect, useState } from 'react'
import { Box, Text, useInput } from 'ink'
import TextInput from 'ink-text-input'
import {
  getConfigPath,
  maskKey,
  MAX_SLOTS,
  parseModelList,
  providerNameFromUrl,
  saveConfig,
  type CliConfig,
  type CliProvider,
  type CliSlot,
} from '../config'
import { getLabels, type CliLanguage } from '../i18n'
import { fetchAllProviderModels, type ProviderModels } from '../models-api'
import { SelectList } from './components/SelectList'

type WizardStep =
  | 'providers'
  | 'provider-actions'
  | 'p-baseUrl'
  | 'p-apiKey'
  | 'p-name'
  | 'models-loading'
  | 'models-provider' // 第一步：选 provider
  | 'models-pick'     // 第二步：选该 provider 的模型
  | 'models-manual'
  | 'maxTokens'
  | 'language'
  | 'summary'

export interface SetupWizardProps {
  existing?: CliConfig | null
  /** 直接跳到模型选择（/model 快捷入口，要求 existing 已有 providers） */
  modelsOnly?: boolean
  onDone: (config: CliConfig) => void
  onCancel?: () => void
}

const DEFAULT_MAX_TOKENS = 4000
const TEXT_STEPS: WizardStep[] = ['p-baseUrl', 'p-apiKey', 'p-name', 'models-manual', 'maxTokens']
/** SelectList value 编码：provider 与 model 的分隔符（不可打印字符避免冲突） */
const SEP = '\u0000'

export function SetupWizard({ existing, modelsOnly = false, onDone, onCancel }: SetupWizardProps) {
  const [language, setLanguage] = useState<CliLanguage>(existing?.language || 'zh')
  const labels = getLabels(language).wizard

  const hasProviders = (existing?.providers.length || 0) > 0
  const [step, setStep] = useState<WizardStep>(() => {
    if (modelsOnly) return 'models-loading'
    return hasProviders ? 'providers' : 'p-baseUrl'
  })
  const [input, setInput] = useState('')
  const [providers, setProviders] = useState<CliProvider[]>(existing?.providers || [])
  const [slots, setSlots] = useState<CliSlot[]>(existing?.slots || [])
  const [maxTokens, setMaxTokens] = useState<number>(existing?.maxTokens || DEFAULT_MAX_TOKENS)

  // 添加/编辑 provider 子流程状态
  const [editingIndex, setEditingIndex] = useState<number | null>(null)
  const [draftBaseUrl, setDraftBaseUrl] = useState('')
  const [draftApiKey, setDraftApiKey] = useState('')
  const [actionIndex, setActionIndex] = useState(0)

  // 模型聚合拉取结果与当前浏览的 provider
  const [providerModels, setProviderModels] = useState<ProviderModels[]>([])
  const [pickingProvider, setPickingProvider] = useState('')

  useEffect(() => {
    if (step !== 'models-loading') return
    let cancelled = false
    void fetchAllProviderModels(providers).then(results => {
      if (cancelled) return
      setProviderModels(results)
      const withModels = results.filter(r => r.models.length > 0)
      if (withModels.length === 0) {
        setInput(slots.map(s => s.model).join(', '))
        setStep('models-manual')
      } else if (providers.length === 1) {
        // 单 provider 跳过选择 provider 一步
        setPickingProvider(providers[0].name)
        setStep('models-pick')
      } else {
        setStep('models-provider')
      }
    })
    return () => {
      cancelled = true
    }
  }, [step]) // eslint-disable-line react-hooks/exhaustive-deps

  const editingProvider = editingIndex !== null ? providers[editingIndex] : undefined

  const goBack = () => {
    switch (step) {
      case 'providers':
        onCancel?.()
        break
      case 'provider-actions':
        setStep('providers')
        break
      case 'p-baseUrl':
        if (!hasProviders && providers.length === 0) {
          onCancel?.()
          break
        }
        setInput('')
        setStep('providers')
        break
      case 'p-apiKey':
        setInput(draftBaseUrl)
        setStep('p-baseUrl')
        break
      case 'p-name':
        setInput('')
        setStep('p-apiKey')
        break
      case 'models-provider':
      case 'models-manual':
        if (modelsOnly) {
          onCancel?.()
          break
        }
        setInput('')
        setStep('providers')
        break
      case 'models-pick':
        if (providers.length === 1) {
          if (modelsOnly) onCancel?.()
          else setStep('providers')
        } else {
          setStep('models-provider')
        }
        break
      case 'maxTokens':
        setStep('models-loading')
        break
      case 'language':
        setInput('')
        setStep('maxTokens')
        break
      case 'summary':
        setStep('language')
        break
      default:
        break
    }
  }

  // TextInput 步骤和摘要页的 Esc/Enter 由向导层处理（SelectList 步骤自带按键处理）
  useInput((_char, key) => {
    if (key.escape && (TEXT_STEPS.includes(step) || step === 'summary')) {
      goBack()
      return
    }
    if (key.return && step === 'summary') {
      const config: CliConfig = {
        version: 1,
        region: existing?.region || 'cn',
        language,
        providers,
        slots,
        ...(maxTokens ? { maxTokens } : {}),
        apiKeys: existing?.apiKeys || {},
        ...(existing?.baseUrls ? { baseUrls: existing.baseUrls } : {}),
        ...(existing?.exportDir ? { exportDir: existing.exportDir } : {}),
        ...(existing?.autoExport !== undefined ? { autoExport: existing.autoExport } : {}),
        ...(existing?.autoExportDir ? { autoExportDir: existing.autoExportDir } : {}),
        ...(existing?.answerRange ? { answerRange: existing.answerRange } : {}),
      }
      saveConfig(config)
      onDone(config)
    }
  })

  const submitText = (value: string) => {
    const trimmed = value.trim()
    switch (step) {
      case 'p-baseUrl': {
        const next = (trimmed || editingProvider?.baseUrl || '').replace(/\/+$/, '')
        if (!next) return
        setDraftBaseUrl(next)
        setInput('')
        setStep('p-apiKey')
        break
      }
      case 'p-apiKey': {
        const next = trimmed || editingProvider?.apiKey || ''
        if (!next) return
        setDraftApiKey(next)
        setInput(editingProvider?.name || '')
        setStep('p-name')
        break
      }
      case 'p-name': {
        const fallback = editingProvider?.name || providerNameFromUrl(draftBaseUrl)
        const name = trimmed || fallback
        const provider: CliProvider = { name, baseUrl: draftBaseUrl, apiKey: draftApiKey }
        setProviders(prev => {
          const next = [...prev]
          if (editingIndex !== null) {
            const oldName = next[editingIndex].name
            next[editingIndex] = provider
            // provider 改名时同步 slots 引用
            if (oldName !== name) {
              setSlots(s => s.map(slot => (slot.provider === oldName ? { ...slot, provider: name } : slot)))
            }
          } else {
            next.push(provider)
          }
          return next
        })
        setEditingIndex(null)
        setInput('')
        setStep('providers')
        break
      }
      case 'models-manual': {
        const list = parseModelList(trimmed || slots.map(s => s.model).join(','))
        if (list.length === 0 || providers.length === 0) return
        setSlots(list.map(model => ({ model, provider: providers[0].name })))
        setInput('')
        if (modelsOnly) setStep('summary')
        else setStep('maxTokens')
        break
      }
      case 'maxTokens': {
        const parsed = trimmed ? Number.parseInt(trimmed, 10) : maxTokens
        if (!Number.isInteger(parsed) || parsed < 128 || parsed > 32_768) return
        setMaxTokens(parsed)
        setInput('')
        setStep('language')
        break
      }
      default:
        break
    }
  }

  const startAddProvider = () => {
    setEditingIndex(null)
    setDraftBaseUrl('')
    setDraftApiKey('')
    setInput('')
    setStep('p-baseUrl')
  }

  const startEditProvider = (index: number) => {
    setEditingIndex(index)
    setDraftBaseUrl(providers[index].baseUrl)
    setDraftApiKey(providers[index].apiKey)
    setInput(providers[index].baseUrl)
    setStep('p-baseUrl')
  }

  const proceedAfterModels = () => {
    setInput('')
    if (modelsOnly) setStep('summary')
    else setStep('maxTokens')
  }

  /** 第二步确认：替换该 provider 名下的槽位选择，其余 provider 的保留 */
  const confirmProviderModels = (models: string[]) => {
    const others = slots.filter(s => s.provider !== pickingProvider)
    const next = [...others, ...models.map(model => ({ model, provider: pickingProvider }))].slice(0, MAX_SLOTS)
    setSlots(next)
    if (providers.length === 1) {
      proceedAfterModels()
    } else {
      setStep('models-provider')
    }
  }

  const fetchErrors = providerModels.filter(r => r.error)

  return (
    <Box flexDirection="column" paddingX={1}>
      <Text bold color="cyan">◆ {labels.title}</Text>

      {step === 'providers' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.providersTitle}</Text>
          <SelectList
            items={[
              ...providers.map((p, i) => ({ value: `p:${i}`, label: p.name, hint: p.baseUrl })),
              { value: 'add', label: labels.addProvider },
              ...(providers.length > 0 && slots.length >= 0
                ? [{ value: 'continue', label: labels.continueNext }]
                : []),
            ]}
            initialSelected={providers.length > 0 ? ['continue'] : ['add']}
            onConfirm={([value]) => {
              if (value === 'add') startAddProvider()
              else if (value === 'continue') setStep('models-loading')
              else {
                setActionIndex(Number.parseInt(value.slice(2), 10))
                setStep('provider-actions')
              }
            }}
            onCancel={goBack}
            hintText={labels.selectHint}
          />
        </Box>
      )}

      {step === 'provider-actions' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.providerActions(providers[actionIndex]?.name || '')}</Text>
          <SelectList
            items={[
              { value: 'edit', label: labels.editProvider },
              { value: 'delete', label: labels.deleteProvider },
              { value: 'back', label: labels.goBack },
            ]}
            onConfirm={([value]) => {
              if (value === 'edit') startEditProvider(actionIndex)
              else if (value === 'delete') {
                const removed = providers[actionIndex]?.name
                setProviders(prev => prev.filter((_, i) => i !== actionIndex))
                setSlots(prev => prev.filter(s => s.provider !== removed))
                setStep('providers')
              } else setStep('providers')
            }}
            onCancel={() => setStep('providers')}
            hintText={labels.selectHint}
          />
        </Box>
      )}

      {step === 'p-baseUrl' && (
        <StepPrompt
          title={labels.stepBaseUrl}
          hint={editingProvider ? labels.keepCurrent(editingProvider.baseUrl) : undefined}
        >
          <TextInput value={input} onChange={setInput} onSubmit={submitText} placeholder={editingProvider?.baseUrl} />
        </StepPrompt>
      )}

      {step === 'p-apiKey' && (
        <StepPrompt
          title={labels.stepApiKey}
          hint={editingProvider ? labels.keepCurrent(maskKey(editingProvider.apiKey)) : undefined}
        >
          <TextInput value={input} onChange={setInput} onSubmit={submitText} mask="*" />
        </StepPrompt>
      )}

      {step === 'p-name' && (
        <StepPrompt title={labels.stepProviderName} hint={providerNameFromUrl(draftBaseUrl)}>
          <TextInput
            value={input}
            onChange={setInput}
            onSubmit={submitText}
            placeholder={editingProvider?.name || providerNameFromUrl(draftBaseUrl)}
          />
        </StepPrompt>
      )}

      {step === 'models-loading' && (
        <Box marginTop={1}>
          <Text dimColor>◐ {labels.fetchingModels}</Text>
        </Box>
      )}

      {step === 'models-provider' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.pickProviderTitle(slots.length, MAX_SLOTS)}</Text>
          {slots.map((s, i) => (
            <Text key={`${s.provider}-${s.model}-${i}`} dimColor>
              {`  [${i + 1}] ${s.model} · ${s.provider}`}
            </Text>
          ))}
          <SelectList
            key={`prov-${slots.length}`}
            items={[
              ...providerModels.map(r => ({
                value: r.provider,
                label: r.provider,
                hint: r.error ? labels.noModels : `${r.models.length}`,
              })),
              ...(slots.length > 0 ? [{ value: SEP, label: labels.doneSelecting }] : []),
            ]}
            initialSelected={slots.length >= MAX_SLOTS ? [SEP] : undefined}
            onConfirm={([value]) => {
              if (value === SEP) {
                proceedAfterModels()
                return
              }
              setPickingProvider(value)
              setStep('models-pick')
            }}
            onCancel={goBack}
            hintText={labels.selectHint}
          />
        </Box>
      )}

      {step === 'models-pick' && (() => {
        const current = providerModels.find(r => r.provider === pickingProvider)
        const othersCount = slots.filter(s => s.provider !== pickingProvider).length
        return (
          <Box flexDirection="column" marginTop={1}>
            <Text>{labels.pickModelsTitle(pickingProvider)}</Text>
            {current?.error ? (
              <Text color="yellow" wrap="truncate-end">
                {labels.providerFetchError(pickingProvider, current.error)}
              </Text>
            ) : null}
            <SelectList
              key={pickingProvider}
              items={(current?.models || []).map(model => ({ value: model, label: model }))}
              multi
              max={Math.max(1, MAX_SLOTS - othersCount)}
              filterable
              initialSelected={slots.filter(s => s.provider === pickingProvider).map(s => s.model)}
              onConfirm={confirmProviderModels}
              onCancel={goBack}
              hintText={labels.multiSelectHint}
            />
          </Box>
        )
      })()}

      {step === 'models-manual' && (
        <StepPrompt
          title={labels.stepModelsManual}
          hint={fetchErrors.length > 0 ? labels.fetchFailed(fetchErrors.map(r => r.error).join('; ')) : undefined}
        >
          <TextInput value={input} onChange={setInput} onSubmit={submitText} />
        </StepPrompt>
      )}

      {step === 'maxTokens' && (
        <StepPrompt title={labels.stepMaxTokens} hint={labels.maxTokensHint}>
          <TextInput value={input} onChange={setInput} onSubmit={submitText} placeholder={String(maxTokens)} />
        </StepPrompt>
      )}

      {step === 'language' && (
        <Box flexDirection="column" marginTop={1}>
          <Text>{labels.stepLanguage}</Text>
          <SelectList
            items={[
              { value: 'zh', label: '中文' },
              { value: 'en', label: 'English' },
            ]}
            initialSelected={[language]}
            onConfirm={values => {
              setLanguage(values[0] as CliLanguage)
              setStep('summary')
            }}
            onCancel={goBack}
            hintText={labels.selectHint}
          />
        </Box>
      )}

      {step === 'summary' && (
        <Box flexDirection="column" marginTop={1}>
          <Text bold>{labels.summaryTitle}</Text>
          {providers.map(p => (
            <Text key={p.name}>
              {'  '}
              <Text dimColor>{p.name}</Text>
              {`  ${p.baseUrl}  ${maskKey(p.apiKey)}`}
            </Text>
          ))}
          {slots.map((s, i) => (
            <Text key={`${s.provider}-${s.model}-${i}`}>
              {`  [${i + 1}] ${s.model}`}
              {providers.length > 1 ? <Text dimColor>{`  · ${s.provider}`}</Text> : null}
            </Text>
          ))}
          <Text>  MaxTokens  {maxTokens}</Text>
          <Text>  Language   {language}</Text>
          <Text dimColor>  → {getConfigPath()}</Text>
          <Box marginTop={1}>
            <Text color="yellow">{labels.summaryConfirm}</Text>
          </Box>
        </Box>
      )}

      {TEXT_STEPS.includes(step) && (
        <Text dimColor>{labels.escBack}</Text>
      )}
    </Box>
  )
}

function StepPrompt({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Box flexDirection="column" marginTop={1}>
      <Text>{title}</Text>
      {hint ? <Text dimColor>{hint}</Text> : null}
      <Box>
        <Text color="cyan">{'❯ '}</Text>
        {children}
      </Box>
    </Box>
  )
}
