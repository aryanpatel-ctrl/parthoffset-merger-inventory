import { Module } from '@nestjs/common';
import { NotificationsModule } from '../../modules/notifications/notifications.module';
import { UsersModule } from '../../modules/users/users.module';
import { CompatNotificationsController } from '../notifications/compat-notifications.controller';
import { CompatAuthController } from './compat-auth.controller';
import { CompatUserController } from './compat-user.controller';
import { OldUserService } from './old-user.service';

/** Phase S1: signing in, the current user, passwords, and the app shell's notifications */
@Module({
  imports: [UsersModule, NotificationsModule],
  controllers: [CompatAuthController, CompatUserController, CompatNotificationsController],
  providers: [OldUserService],
  exports: [OldUserService],
})
export class CompatAuthModule {}
