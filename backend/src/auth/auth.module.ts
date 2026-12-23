import { type MiddlewareConsumer, Module, type NestModule, RequestMethod } from '@nestjs/common';
import { AuthMiddleware } from './auth.middleware';
import { MediaTickets, MediaTicketsController } from './media-tickets';

@Module({
  controllers: [MediaTicketsController],
  providers: [{ provide: MediaTickets, useValue: new MediaTickets() }],
})
export class AuthModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(AuthMiddleware).forRoutes({ path: '*path', method: RequestMethod.ALL });
  }
}
