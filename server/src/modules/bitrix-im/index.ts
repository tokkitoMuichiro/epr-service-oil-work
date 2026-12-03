import type { BitrixConfig } from '../../disk/index.js'
import { normalizeWebhookUrl } from '../../disk/live.js'
import { log } from '../../log.js'

export interface BitrixImNotifyInput {
  /** Bitrix24 user id (`TO_USER_ID`). */
  toBitrixUserId: string
  message: string
}

export interface BitrixIm {
  /** Personal message via `im.notify`. Failures must not throw to callers that need fail-soft. */
  notify(input: BitrixImNotifyInput): Promise<void>
}

interface RestBody {
  result?: unknown
  error?: string
  error_description?: string
}

function configured(value: string | undefined): string | null {
  const trimmed = value?.trim()
  return trimmed && !/^<.*>$/.test(trimmed) ? trimmed : null
}

/** Live Bitrix24 `im.notify` — logs and swallows errors (transfer must stay successful). */
export function createLiveBitrixIm(options: { webhookUrl: string; fetchImpl?: typeof fetch }): BitrixIm {
  const base = normalizeWebhookUrl(options.webhookUrl)
  const doFetch = options.fetchImpl ?? fetch

  return {
    async notify(input) {
      try {
        let response: Response
        try {
          response = await doFetch(`${base}im.notify.json`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              USER_ID: Number(input.toBitrixUserId),
              MESSAGE: input.message,
              TYPE: 'SYSTEM',
            }),
          })
        } catch (error) {
          log.error('Bitrix im.notify: сеть недоступна', error)
          return
        }
        const body = (await response.json().catch(() => null)) as RestBody | null
        const code = body?.error ?? ''
        if (response.ok && body && !code) return
        log.error(
          `Bitrix im.notify не удался (${response.status}${code ? ` ${code}` : ''}): ${body?.error_description ?? input.toBitrixUserId}`,
        )
      } catch (error) {
        log.error('Bitrix im.notify: неожиданная ошибка', error)
      }
    },
  }
}

/** Mock / tests: no network. */
export function createMockBitrixIm(): BitrixIm {
  return {
    async notify() {
      /* no-op */
    },
  }
}

export function bitrixImFromConfig(config: BitrixConfig, fetchImpl?: typeof fetch): BitrixIm {
  const webhookUrl = configured(config.webhookUrl)
  return config.mode === 'live' && webhookUrl
    ? createLiveBitrixIm({ webhookUrl, fetchImpl })
    : createMockBitrixIm()
}
