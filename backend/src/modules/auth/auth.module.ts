import { DynamicModule, Global, Module, OnModuleInit } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { z } from 'zod';
import { Env } from '../../config/env';
import { SettingsService } from '../../core/settings/settings.service';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { ImpersonationService } from './impersonation.service';
import { LockoutService } from './lockout.service';
import { PasswordsService } from './passwords.service';

const SERVICES = [AuthService, LockoutService, PasswordsService, ImpersonationService];

const whole = (min: number, max: number) => z.number().int().min(min).max(max);

/**
 * Signing in: login with the lock-out, sessions (refresh, logout, logout everywhere), passwords (first-login change,
 * own change, forgotten password) and impersonation. Global: the sign-in check of every route and the users admin
 * use its services.
 */
@Global()
@Module({})
export class AuthModule implements OnModuleInit {
  constructor(private readonly settings: SettingsService) {}

  static forRoot(env: Env): DynamicModule {
    return {
      module: AuthModule,
      imports: [JwtModule.register({ secret: env.JWT_SECRET })],
      controllers: [AuthController],
      providers: SERVICES,
      exports: SERVICES,
    };
  }

  onModuleInit(): void {
    // The current app's limits in production (main:backend/middlewares/rateLimiter.middleware.js)
    this.settings.define({ key: 'auth.login_max_failures', label: 'Failed logins (or password checks) before a lock-out', schema: whole(1, 1000), default: 10, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.login_window_minutes', label: 'Minutes failed logins are counted over (and the lock-out lasts)', schema: whole(1, 1440), default: 15, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.reset_max_attempts', label: 'Password-link requests per IP before a lock-out', schema: whole(1, 1000), default: 5, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.reset_window_minutes', label: 'Minutes password-link requests are counted over', schema: whole(1, 1440), default: 60, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.reset_link_valid_minutes', label: 'Minutes a forgotten-password link works', schema: whole(5, 1440), default: 60, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.welcome_link_valid_hours', label: "Hours a new user's welcome link works", schema: whole(1, 720), default: 72, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.password_min_length', label: 'Shortest password', schema: whole(6, 64), default: 8, scopes: ['tenant'] });
    this.settings.define({ key: 'auth.impersonation_minutes', label: 'Minutes an impersonation lasts', schema: whole(5, 720), default: 60, scopes: ['tenant'] });
  }
}
