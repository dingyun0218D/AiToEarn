import type { ArgumentsHost } from '@nestjs/common'
import type { AssetsConfig, StorageProvider } from '@yikart/assets'
import type { Request, Response } from 'express'
import type { Observable } from 'rxjs'
import type { RelayClientService } from './relay-client.service'
import { firstValueFrom } from 'rxjs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { RelayAccountException } from './relay-account.exception'
import { RelayAuthException } from './relay-auth.exception'
import { RelayExceptionFilter } from './relay-exception.filter'

const axiosMock = vi.hoisted(() => ({
  request: vi.fn(),
}))

vi.mock('axios', () => ({
  default: axiosMock.request,
}))

vi.mock('../../../config', () => ({
  relayConfigSchema: z.object({
    serverUrl: z.string(),
    apiKey: z.string(),
    callbackUrl: z.string(),
  }),
}))

const relayConfig = {
  serverUrl: 'https://relay.example.test',
  apiKey: 'relay-key',
  callbackUrl: 'http://localhost:8080/api/v2/channels/relay/callback',
}

describe('relay exception filter', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    axiosMock.request.mockResolvedValue({
      status: 200,
      data: { code: 0, data: { ok: true } },
    })
  })

  it('issues a one-time ticket for the relay auth callback', async () => {
    const response = createResponse()
    const request = {
      method: 'GET',
      originalUrl: '/api/v2/channels/accounts/auth/twitter?groupId=group-1&redirectUri=https%3A%2F%2Fclient.example.test%2Fredirect',
      query: {
        groupId: 'group-1',
      },
      headers: {
        'authorization': 'Bearer token',
        'host': 'localhost:3002',
        'content-length': '100',
        'x-locale': 'zh-CN',
      },
      user: { id: 'user-1' },
    }
    const redisService = createRedisService()
    const filter = new RelayExceptionFilter(relayConfig, undefined, undefined, redisService)
    const logger = createLogger()
    Reflect.set(filter, 'logger', logger)

    await firstValueFrom(filter.catch(new RelayAuthException(), createHost(request, response)) as Observable<unknown>)

    const proxyRequest = axiosMock.request.mock.calls[0][0]
    const url = new URL(proxyRequest.url)
    expect(url.searchParams.has('groupId')).toBe(false)
    expect(url.searchParams.get('redirectUri')).toBe('https://client.example.test/redirect')
    const callbackUrl = new URL(url.searchParams.get('callbackUrl')!)
    const ticket = callbackUrl.searchParams.get('ticket')
    expect(ticket).toMatch(/^[0-9a-f]{64}$/)
    expect(callbackUrl.searchParams.has('userId')).toBe(false)
    expect(callbackUrl.searchParams.has('groupId')).toBe(false)
    expect(redisService.saveRelayCallbackTicket).toHaveBeenCalledWith(ticket, { userId: 'user-1', groupId: 'group-1' })
    expect(proxyRequest.data).toBeUndefined()
    expect(proxyRequest.headers).toEqual({
      'x-locale': 'zh-CN',
      'x-api-key': 'relay-key',
    })
    expect(logger.debug).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'GET',
        url: expect.stringContaining('callbackUrl='),
        data: undefined,
      }),
    )
    expect(response.status).toHaveBeenCalledWith(200)
    expect(response.json).toHaveBeenCalledWith({ code: 0, data: { ok: true } })
  })

  it('removes local groupId from relay auth body', async () => {
    const response = createResponse()
    const request = {
      method: 'POST',
      originalUrl: '/api/v2/channels/accounts/auth/twitter',
      headers: {},
      body: {
        groupId: 'group-1',
        redirectUri: 'https://client.example.test/redirect',
        keep: 'value',
      },
      user: { id: 'user-1' },
    }
    const redisService = createRedisService()
    const filter = new RelayExceptionFilter(relayConfig, undefined, undefined, redisService)

    await firstValueFrom(filter.catch(new RelayAuthException(), createHost(request, response)) as Observable<unknown>)

    const proxyRequest = axiosMock.request.mock.calls[0][0]
    expect(proxyRequest.url).toBe('https://relay.example.test/api/v2/channels/accounts/auth/twitter')
    const callbackUrl = new URL(proxyRequest.data.callbackUrl)
    const ticket = callbackUrl.searchParams.get('ticket')
    expect(ticket).toMatch(/^[0-9a-f]{64}$/)
    expect(callbackUrl.searchParams.has('userId')).toBe(false)
    expect(proxyRequest.data).toEqual({
      redirectUri: 'https://client.example.test/redirect',
      keep: 'value',
      callbackUrl: proxyRequest.data.callbackUrl,
    })
    expect(proxyRequest.data).not.toHaveProperty('groupId')
    expect(redisService.saveRelayCallbackTicket).toHaveBeenCalledWith(ticket, { userId: 'user-1', groupId: 'group-1' })
  })

  it('reads R2 cdnEndpoint objects through StorageProvider instead of unauthenticated endpoint GET', async () => {
    const response = createResponse()
    const request = {
      method: 'POST',
      originalUrl: '/v2/channels/publish/flows',
      headers: {},
      body: {
        accountId: 'local-account-1',
        imgUrlList: [
          'https://pub-r2.example.dev/user/media/202612/photo.jpg',
        ],
      },
      user: { id: 'user-1' },
    }
    const assetsConfig = {
      provider: 's3',
      region: 'auto',
      accessKeyId: 'key',
      secretAccessKey: 'secret',
      bucketName: 'aitoearn',
      endpoint: 'https://account.r2.cloudflarestorage.com',
      cdnEndpoint: 'https://pub-r2.example.dev',
      forcePathStyle: false,
    } as AssetsConfig
    const buffer = Buffer.from('fake-jpeg-bytes')
    const storageProvider = {
      parsePathFromUrl: vi.fn(() => 'user/media/202612/photo.jpg'),
      headObject: vi.fn(async () => ({ contentType: 'image/jpeg', contentLength: buffer.byteLength })),
      getObject: vi.fn(async () => ({ buffer })),
    } as unknown as StorageProvider
    const relayClientService = {
      uploadFileBuffer: vi.fn(async () => 'https://relay-cdn.example.test/uploaded/photo.jpg'),
      uploadFileFromLocalUrl: vi.fn(),
    } as unknown as RelayClientService

    const filter = new RelayExceptionFilter(
      relayConfig,
      assetsConfig,
      relayClientService,
      createRedisService() as any,
      storageProvider,
    )

    const exception = new RelayAccountException('relay-account-1', 'local-account-1')
    await firstValueFrom(filter.catch(exception, createHost(request, response)) as Observable<unknown>)

    expect(storageProvider.parsePathFromUrl).toHaveBeenCalledWith('https://pub-r2.example.dev/user/media/202612/photo.jpg')
    expect(storageProvider.headObject).toHaveBeenCalledWith('user/media/202612/photo.jpg')
    expect(storageProvider.getObject).toHaveBeenCalledWith('user/media/202612/photo.jpg')
    expect(relayClientService.uploadFileBuffer).toHaveBeenCalledWith(buffer, 'photo.jpg', 'image/jpeg')
    expect(relayClientService.uploadFileFromLocalUrl).not.toHaveBeenCalled()

    const proxyRequest = axiosMock.request.mock.calls[0][0]
    expect(proxyRequest.data).toEqual({
      accountId: 'relay-account-1',
      imgUrlList: ['https://relay-cdn.example.test/uploaded/photo.jpg'],
    })
  })

  it('strips bucket prefix when endpoint URL uses path style', async () => {
    const response = createResponse()
    const request = {
      method: 'POST',
      originalUrl: '/v2/channels/publish/flows',
      headers: {},
      body: {
        videoUrl: 'http://rustfs.local:9000/aitoearn/user/media/202612/clip.mp4',
      },
      user: { id: 'user-1' },
    }
    const assetsConfig = {
      provider: 's3',
      region: 'us-east-1',
      accessKeyId: 'rustfsadmin',
      secretAccessKey: 'rustfsadmin',
      bucketName: 'aitoearn',
      endpoint: 'http://rustfs.local:9000',
      cdnEndpoint: 'http://localhost:8080/oss',
      forcePathStyle: true,
    } as AssetsConfig
    const buffer = Buffer.from('fake-mp4-bytes')
    const storageProvider = {
      parsePathFromUrl: vi.fn(() => 'aitoearn/user/media/202612/clip.mp4'),
      headObject: vi.fn(async () => ({ contentType: 'video/mp4', contentLength: buffer.byteLength })),
      getObject: vi.fn(async () => ({ buffer })),
    } as unknown as StorageProvider
    const relayClientService = {
      uploadFileBuffer: vi.fn(async () => 'https://relay-cdn.example.test/uploaded/clip.mp4'),
      uploadFileFromLocalUrl: vi.fn(),
    } as unknown as RelayClientService

    const filter = new RelayExceptionFilter(
      relayConfig,
      assetsConfig,
      relayClientService,
      createRedisService() as any,
      storageProvider,
    )

    const exception = new RelayAccountException('relay-account-1', 'local-account-1')
    await firstValueFrom(filter.catch(exception, createHost(request, response)) as Observable<unknown>)

    expect(storageProvider.headObject).toHaveBeenCalledWith('user/media/202612/clip.mp4')
    expect(storageProvider.getObject).toHaveBeenCalledWith('user/media/202612/clip.mp4')
    expect(relayClientService.uploadFileBuffer).toHaveBeenCalledWith(buffer, 'clip.mp4', 'video/mp4')
  })
})

function createResponse() {
  const response = {
    status: vi.fn(() => response),
    json: vi.fn(),
  }
  return response
}

function createLogger() {
  return {
    debug: vi.fn(),
    log: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
  }
}

function createRedisService() {
  return {
    saveRelayCallbackTicket: vi.fn(async () => true),
  }
}

function createHost(request: Partial<Request> & { user?: { id?: string } }, response: Partial<Response>): ArgumentsHost {
  return {
    switchToHttp: () => ({
      getRequest: () => request,
      getResponse: () => response,
      getNext: vi.fn(),
    }),
  } as unknown as ArgumentsHost
}
