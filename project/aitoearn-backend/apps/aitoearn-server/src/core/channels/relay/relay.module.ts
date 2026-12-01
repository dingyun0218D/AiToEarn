import { Global, Module } from '@nestjs/common'
import { APP_FILTER } from '@nestjs/core'
import { StorageProvider } from '@yikart/assets'
import { ServerRedisService } from '../../../common/redis'
import { config } from '../../../config'
import { ChannelsModule } from '../channels.module'
import { RelayClientService } from './relay-client.service'
import { RelayExceptionFilter } from './relay-exception.filter'

@Global()
@Module({
  imports: [ChannelsModule],
  providers: [
    {
      provide: APP_FILTER,
      useFactory: (
        relayClientService: RelayClientService,
        redisService: ServerRedisService,
        storageProvider: StorageProvider,
      ) =>
        new RelayExceptionFilter(config.relay, config.assets, relayClientService, redisService, storageProvider),
      inject: [RelayClientService, ServerRedisService, StorageProvider],
    },
  ],
})
export class RelayModule {}
