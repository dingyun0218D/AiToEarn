import { afterEach, describe, expect, it, vi } from 'vitest'

const mockState = vi.hoisted(() => ({
  config: {
    relay: undefined as
      | { serverUrl: string, apiKey: string, callbackUrl: string, directPlatforms?: string[] }
      | undefined,
  },
}))

vi.mock('@yikart/mongodb', () => ({
  AssetType: {
    PublishMedia: 'publishMedia',
  },
}))

vi.mock('../../../config', () => ({
  get config() {
    return mockState.config
  },
}))

import { RelayClientService } from './relay-client.service'

describe('relayClientService', () => {
  afterEach(() => {
    mockState.config.relay = undefined
  })

  it('returns false when relay is not configured', () => {
    const service = new RelayClientService()

    expect(service.enabled).toBe(false)
    expect(service.shouldRelayPlatform('twitter')).toBe(false)
    expect(service.shouldRelayPlatform()).toBe(false)
  })

  it('skips relay for configured directPlatforms (case-insensitive) and keeps relay for others', () => {
    mockState.config.relay = {
      serverUrl: 'https://aitoearn.ai/api',
      apiKey: 'ai_test',
      callbackUrl: 'http://localhost:8080/api/v2/channels/relay/callback',
      directPlatforms: ['Twitter'],
    }
    const service = new RelayClientService()

    expect(service.enabled).toBe(true)
    expect(service.shouldRelayPlatform('twitter')).toBe(false)
    expect(service.shouldRelayPlatform('TWITTER')).toBe(false)
    expect(service.shouldRelayPlatform('youtube')).toBe(true)
    expect(service.shouldRelayPlatform()).toBe(true)
  })
})
